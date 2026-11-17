import { voltaParaAFila, type Pedido, type Rota } from '@rota/shared';
import { FORMATO_ROTA_ID } from './comum.js';
import { reconciliarComEntregas } from './reconciliar.js';
import type { Repositorio } from '../db/repositorio.js';

/**
 * Remoção de pedido e de rota depois da publicação (RF-23).
 *
 * O que existia antes era um beco sem saída: pedido `em_rota` não podia ser
 * apagado, e rota publicada não podia ser desfeita. Uma nota importada por
 * engano que entrasse numa rota ficava lá para sempre.
 *
 * A regra que sobrou é uma só, e é sobre HISTÓRICO: o que já foi entregue ou
 * teve insucesso não se apaga. Aquilo aconteceu, tem registro de entrega
 * apontando para ele, e é a memória da operação. Todo o resto é corrigível.
 */

export type ResultadoRemocao =
  | { ok: true; rotaApagada?: string }
  | { ok: false; status: number; erro: string };

const executada = (p: { status: Pedido['status'] }) => p.status === 'entregue' || p.status === 'insucesso';

/**
 * Apaga o pedido. Estando numa rota publicada, a parada dele sai da rota junto
 * — senão o motorista veria no celular uma parada cujo pedido não existe mais,
 * e a confirmação de entrega falharia em campo, longe de quem entenderia.
 *
 * A rota fica com o traçado e os totais da forma ANTIGA: a linha ainda passa
 * pelo lugar da parada removida e a quilometragem segue a da rota original. É
 * assumido de propósito — recalcular exigiria o OSRM e rede, e o motorista pode
 * estar na estrada. A lista de paradas, que é o que ele executa, fica correta.
 *
 * Apagar UM pedido nunca solta os OUTROS. Antes, tirar a última parada com
 * ponto desfazia a rota e devolvia à fila as exceções dela — numa rota rural,
 * dezenas de caixas que já estavam no caminhão e no PDF impresso, sem mais
 * rota onde dar baixa, e sugeridas de novo para o caminhão seguinte. Agora a
 * rota só some quando não sobra nada nela; para soltar tudo, existe o
 * "Desfazer a rota", que é uma decisão explícita.
 *
 * Tudo numa transação na rota: a baixa também é, e as duas lado a lado sem
 * isso deixavam a baixa recém-gravada ser sobrescrita pela rota lida antes
 * dela (parada de volta a "em rota" com o pedido já entregue).
 *
 * O caminho (com rota ou sem) é escolhido por uma leitura solta; se o pedido
 * entrou numa rota ou saiu dela até a hora de gravar, relê e escolhe de novo.
 */
export async function removerPedido(
  repo: Repositorio,
  pedidoId: string,
  registro: { motivo: string } = { motivo: 'apagado no painel' },
): Promise<ResultadoRemocao> {
  for (let tentativa = 0; tentativa < 3; tentativa++) {
    const r = await tentarRemoverPedido(repo, pedidoId, registro);
    if (r) return r;
  }
  return { ok: false, status: 409, erro: 'O pedido mudou de rota enquanto era apagado — atualize a tela e tente de novo' };
}

/** Uma tentativa; null quando o pedido mudou de rota no meio. */
async function tentarRemoverPedido(
  repo: Repositorio,
  pedidoId: string,
  registro: { motivo: string },
): Promise<ResultadoRemocao | null> {
  const pedido = await repo.obterPedido(pedidoId);
  if (!pedido) return { ok: false, status: 404, erro: 'Pedido não encontrado' };
  if (executada(pedido)) return historico(pedido);
  const rotaLida = pedido.rotaId ?? null;

  if (rotaLida) {
    const rotaId = rotaLida;
    // A confirmação do app que ficou de fora da rota (lote recusado ao voltar
    // a rede) entra ANTES: parada e pedido diziam "em rota", e o pedido
    // ENTREGUE era apagado — no cancelado do ERP, com o alerta "avise o
    // motorista para NÃO entregar" de algo já entregue. Entrando, a conferência
    // da transação abaixo o vê executado e recusa: é histórico.
    await reconciliarComEntregas(repo, rotaId);
    const r = await repo.transacaoNaRota<ResultadoRemocao | null>(rotaId, async (rota, ler) => {
      // Relido dentro da transação: uma baixa pode ter chegado depois da
      // primeira leitura.
      const atual = await ler.pedido(pedidoId);
      if (!atual) return { gravar: false, resultado: { ok: false, status: 404, erro: 'Pedido não encontrado' } };
      if (executada(atual)) return { gravar: false, resultado: historico(atual) };
      // Saiu desta rota no meio (baixa "não entregue" o devolve à fila, e ele
      // pode já estar noutra): mexer aqui tiraria do histórico a parada dele e
      // deixaria a rota nova com uma parada sem pedido.
      if (atual.rotaId !== rotaId) return { gravar: false, resultado: null };

      const paradas = rota.paradas.filter((p) => p.pedidoId !== pedidoId);
      const excecoes = (rota.excecoes ?? []).filter((e) => e.pedidoId !== pedidoId);
      // Rota sem parada E sem exceção não é rota: vai embora com o último pedido.
      if (paradas.length === 0 && excecoes.length === 0) {
        return { gravar: true, rota: null, pedidos: {}, apagarPedidos: [pedidoId], resultado: { ok: true, rotaApagada: rotaId } };
      }
      const restantes = [...paradas, ...excecoes];
      const saiu = [...rota.paradas, ...(rota.excecoes ?? [])].find((p) => p.pedidoId === pedidoId);
      const ehExcecao = (rota.excecoes ?? []).some((e) => e.pedidoId === pedidoId);
      // O que sobrou já tem resultado: a rota acabou. Sem isto ela ficava "em
      // execução" para sempre, sem nada a baixar nem como desfazer.
      const acabou = rota.status !== 'rascunho' && restantes.every(executada);
      const nova: Rota = {
        ...rota,
        paradas,
        ...(rota.excecoes ? { excecoes } : {}),
        // Fica escrito NA ROTA quem saiu e por quê: o PDF impresso ainda tem a
        // parada, e o aviso da importação some na próxima.
        ...(saiu
          ? {
              removidos: [
                ...(rota.removidos ?? []),
                {
                  pedidoId,
                  ...(saiu.numero !== undefined ? { numero: `${ehExcecao ? 'E' : ''}${saiu.numero}` } : {}),
                  nome: saiu.nome,
                  ...(saiu.numeroNota !== undefined ? { numeroNota: saiu.numeroNota } : {}),
                  motivo: registro.motivo,
                  em: new Date().toISOString(),
                },
              ],
            }
          : {}),
        ...(acabou ? { status: 'concluida' as const, concluidaEm: rota.concluidaEm ?? new Date().toISOString() } : {}),
      };
      return { gravar: true, rota: nova, pedidos: {}, apagarPedidos: [pedidoId], resultado: { ok: true } };
    });
    // r === null: a rota não existe mais — o pedido apontava para o nada, e
    // cai no apagar simples abaixo.
    if (r) {
      if (r.resultado?.ok && r.resultado.rotaApagada) await repo.apagarPosicao(rotaId);
      return r.resultado;
    }
  }

  // Só se continua onde foi lido: uma publicação que confirmou no meio o pôs
  // numa rota, e apagá-lo deixaria lá uma parada sem pedido.
  const apagou = await repo.apagarPedidoSe(
    pedidoId,
    (atual) => !executada(atual) && (atual.rotaId ?? null) === rotaLida,
  );
  return apagou ? { ok: true } : null;
}

function historico(pedido: Pedido): ResultadoRemocao {
  return {
    ok: false,
    status: 409,
    erro: `Nota ${pedido.numeroNota} já foi executada em campo — é histórico da operação`,
  };
}

/**
 * Desfaz uma rota publicada: os pedidos voltam a ficar disponíveis para montar
 * outra, e a rota desaparece do celular do motorista.
 *
 * Recusa se alguma parada já foi executada. Não é preciosismo: apagar a rota
 * deixaria os registros de entrega apontando para uma rota que não existe, e o
 * Admin Estoque perderia a memória do dia. Quando há entrega, o que se quer é
 * remover UMA parada (removerPedido), não a rota.
 *
 * Conferir, devolver e apagar acontecem numa transação só na rota. Antes a
 * conferência era uma leitura solta e os pedidos voltavam um a um (~0,4 s
 * cada): uma baixa ou confirmação do app que chegasse no meio passava, e a
 * rota era apagada com o pedido já entregue apontando para ela — reproduzido
 * com a baixa real intercalada. E uma falha no meio deixava a rota viva com
 * parte dos pedidos já "prontos", publicáveis numa segunda rota.
 */
export async function removerRota(repo: Repositorio, rotaId: string): Promise<ResultadoRemocao> {
  if (!FORMATO_ROTA_ID.test(rotaId ?? '')) {
    return { ok: false, status: 404, erro: 'Rota não encontrada' };
  }
  // Confirmação do app fora da rota entra antes (ver removerPedido): sem
  // isto, desfazer a rota devolvia à montagem um pedido ENTREGUE — e o
  // caminhão o levava de novo.
  await reconciliarComEntregas(repo, rotaId);
  const r = await repo.transacaoNaRota<ResultadoRemocao>(rotaId, async (rota, ler) => {
    const recusa = (executadas: number) => ({
      gravar: false as const,
      resultado: {
        ok: false as const,
        status: 409,
        erro: `A rota já tem ${executadas} parada(s) executada(s) — apagá-la perderia o histórico do dia. Remova o pedido específico, se for o caso.`,
      },
    });
    const executadas = [...rota.paradas, ...(rota.excecoes ?? [])].filter(executada).length;
    if (executadas > 0) return recusa(executadas);

    // Lidos em paralelo: em série, uma rota rural com centenas de exceções
    // seguraria a transação por dezenas de segundos.
    const ids = [...rota.paradas.map((p) => p.pedidoId), ...(rota.excecoes ?? []).map((e) => e.pedidoId)];
    const lidos = await Promise.all(ids.map((id) => ler.pedido(id)));
    // Só os que AINDA são desta rota. O que teve baixa "não entregue" já
    // voltou à fila e pode estar noutra rota agora; devolvê-lo de novo o
    // soltaria de lá — reproduzido: o pedido ficava livre com a rota nova
    // ainda o levando, e uma terceira publicação o punha em duas rotas vivas.
    const daRota = ids.flatMap((id, i) => {
      const pedido = lidos[i];
      return pedido && pedido.rotaId === rotaId ? [{ id, pedido }] : [];
    });
    // O pedido manda, além da parada: a confirmação do app grava os dois no
    // mesmo lote, mas uma divergência não pode custar o histórico.
    const executadosNoPedido = daRota.filter((x) => executada(x.pedido)).length;
    if (executadosNoPedido > 0) return recusa(executadosNoPedido);

    const aDevolver = daRota.filter((x) => x.pedido.status === 'em_rota');
    const clientes = await Promise.all(aDevolver.map((x) => ler.cliente(x.pedido.clienteId)));
    // Os pedidos voltam ao estado de antes da publicação. Sem isso ficariam
    // `em_rota` para sempre, apontando para uma rota inexistente, e nunca mais
    // entrariam numa rota nova. Só os campos que mudam: gravar o doc inteiro
    // lido antes apagava o que outra tela mudou no meio.
    const pedidos: Record<string, Partial<Pedido>> = {};
    aDevolver.forEach(({ id, pedido }, i) => {
      const volta = voltaParaAFila(pedido, clientes[i]);
      pedidos[id] = {
        status: volta.status,
        rotaId: null,
        ...(volta.enderecoAnterior ? { enderecoAnterior: volta.enderecoAnterior } : {}),
      };
    });
    return { gravar: true, rota: null, pedidos, resultado: { ok: true, rotaApagada: rotaId } };
  });
  if (!r) return { ok: false, status: 404, erro: 'Rota não encontrada' };
  // A posição compartilhada morre com a rota: dado de localização não pode
  // sobreviver ao motivo que o justificava, e sem isto ele viraria lixo
  // permanente numa coleção que ninguém mais lê.
  if (r.resultado.ok) await repo.apagarPosicao(rotaId);
  return r.resultado;
}
