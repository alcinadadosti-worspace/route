import type { Cliente, EnderecoFiscal, GeoPonto, Pedido, StatusMapeamento } from '@rota/shared';
import { chaveDeEndereco, pontosRepetidos, statusForaDeRota } from '@rota/shared';
import type { Repositorio } from '../db/repositorio.js';
import type { Geocodificador } from '../geocodificacao/google.js';
import { buscarPonto } from '../geocodificacao/desfecho.js';

/**
 * Localização de endereços em LOTES, separada da importação (seção 9).
 *
 * Nasceu de uma falha real: a importação da planilha geocodificava tudo dentro
 * da requisição HTTP e não terminava — ~1300 endereços novos por ciclo, cada um
 * uma ida à Google, e o proxy do Render cortava a requisição no meio (o
 * navegador reportava "erro de CORS", que despista de vez).
 *
 * Dois motivos para ser um passo próprio, e o segundo importa tanto quanto:
 * 1. cabe no tempo — o painel chama em lotes e mostra progresso;
 * 2. a busca é PAGA. Um passo explícito, com contagem antes e depois, deixa o
 *    Admin Estoque ver quanto vai gastar e parar no meio se quiser.
 */

/**
 * O CURSOR do painel: a fila é a lista ordenada de clientes com pedido
 * esperando ponto, e cada chamada olha `[pular, pular + limite)`. Do lote,
 * quem ganha ponto SAI da fila; quem fica é `semResultado` + `falhas`. Por isso
 * o painel faz `pular += semResultado + falhas` — e a chamada seguinte começa
 * exatamente depois deste lote, sem saltar nem repetir ninguém.
 *
 * Com `pular += semResultado` só (o contrato antigo), a falha passageira ficava
 * intercalada com os "sem resultado": metade das falhas nunca era retentada, o
 * painel contava "sem resultado" a mais e o último lote dizia `restantes: 0`
 * com clientes ainda por olhar.
 */
export interface ResultadoLote {
  /** Clientes da fila DEPOIS deste lote, ainda não olhados neste clique.
   * Zero = o clique acabou (as `falhas` ficam para o próximo). */
  restantes: number;
  /** Clientes RESOLVIDOS neste lote: ganharam ponto, ou não têm resultado
   * definitivo. Zero = nada se resolveu (a Google não está respondendo): o
   * painel para em vez de girar. */
  processados: number;
  geocodificados: number;
  aproximados: number;
  /**
   * Clientes do lote SEM resultado DEFINITIVO: a Google não acha o endereço
   * (ou acha fora do município, ou só o ponto que o Admin descartou), ou
   * não há o cadastro do cliente para buscar. Ficam na fila, com a marca que
   * evita pagar a mesma busca outra vez.
   */
  semResultado: number;
  /**
   * Clientes do lote que ficaram SEM RESPOSTA: a Google falhou nesta
   * tentativa (rede, 5xx, cota) ou recusou e o lote parou antes deles. Ficam
   * na fila SEM marca — o próximo clique tenta de novo.
   */
  falhas: number;
  /** Presente quando houve falha: o motivo, para a tela, e se a Google
   * RECUSOU (cota, chave) e o lote parou — aí não adianta seguir. */
  falha?: { motivo: string; parouLote: boolean };
}

/** Tamanho do lote: cabe folgado numa requisição (~20 s no pior caso) e dá
 * progresso visível de verdade. Não é para maximizar — é para nunca estourar. */
export const TAMANHO_DO_LOTE = 100;

export async function localizarEnderecos(
  repo: Repositorio,
  geocodificador: Geocodificador | null,
  opcoes: { limite?: number; pular?: number } = {},
): Promise<ResultadoLote> {
  const limite = opcoes.limite ?? TAMANHO_DO_LOTE;
  const pular = Math.max(0, opcoes.pular ?? 0);

  const vazio: ResultadoLote = {
    restantes: 0,
    processados: 0,
    geocodificados: 0,
    aproximados: 0,
    semResultado: 0,
    falhas: 0,
  };
  if (!geocodificador) return vazio;

  // A fila sai dos PEDIDOS que esperam ponto, não de uma varredura de clientes:
  // é a lista exata (pedido só fica `pendente_de_mapeamento` porque o cliente
  // não tem coordenada) e já exclui quem só faz retirada — metade da base, que
  // nunca recebe visita e cujo endereço seria dinheiro jogado fora.
  // Ordenado para o fatiamento ser estável entre chamadas: sem ordem definida,
  // `pular` saltaria clientes diferentes a cada lote.
  const fila = [...(await repo.clientesComEntregaPendente())].sort();
  const idsDoLote = fila.slice(pular, pular + limite);
  const lote = await repo.clientesPorIds(idsDoLote);

  // Pedido de cliente cujo cadastro não existe: não há o que buscar, e ele
  // continua na fila. Conta como "sem resultado" para o cursor do painel
  // passar por ele — sem contar, o lote seguinte recomeçava um antes e
  // repetia o último cliente deste.
  const semCadastro = idsDoLote.length - lote.length;
  const resultado: ResultadoLote = { ...vazio, processados: idsDoLote.length, semResultado: semCadastro };
  // `restantes` conta a fila INTEIRA depois deste lote, não o pedaço buscado
  // — senão o painel pararia achando que acabou no primeiro lote.
  resultado.restantes = Math.max(0, fila.length - (pular + idsDoLote.length));
  if (lote.length === 0) return resultado;

  // Concorrência modesta: a Google limita taxa, e estourar o limite devolve
  // erro para TODOS os endereços do lote — perder o lote inteiro é pior do que
  // demorar mais alguns segundos.
  const CONCORRENCIA = 10;
  const agora = new Date().toISOString();
  const comPonto = new Set<string>();
  const achados: Array<{ id: string; coordenada: GeoPonto; precisa: boolean; endereco: EnderecoFiscal }> = [];
  const falhas: Array<{ id: string; chave: string }> = [];
  /** A falha que vai para a tela: a que parou o lote, se houve; senão a primeira. */
  let falha: ResultadoLote['falha'];
  const parar = () => falha?.parouLote === true;

  for (let i = 0; i < lote.length; i += CONCORRENCIA) {
    const fatia = lote.slice(i, i + CONCORRENCIA);
    // Cota estourada ou chave recusada: toda chamada seguinte daria o mesmo
    // erro. Não adianta seguir batendo — o resto do lote fica para depois.
    if (parar()) {
      resultado.falhas += fatia.length;
      continue;
    }
    await Promise.all(
      fatia.map(async ({ id, ...cliente }) => {
        // Já tem ponto (GPS do cadastro trazido depois, retirada liberada):
        // só falta promover os pedidos. Buscar de novo pagaria a Google para
        // TROCAR um pin exato por um palpite.
        if (cliente.coordenada) {
          comPonto.add(id);
          return;
        }
        // Este MESMO endereço já foi buscado e não achou: não paga de novo. Cada
        // clique em "Localizar" pagava outra vez por todos os rurais do ciclo.
        // Endereço que muda (planilha nova) muda a chave, e aí tenta.
        const chave = chaveDeEndereco(cliente.enderecoFiscal);
        if (cliente.buscaSemResultado?.chave === chave) {
          resultado.semResultado += 1;
          return;
        }
        // Ponto preciso, ou aproximado NO MUNICÍPIO CERTO (rural): os dois
        // servem de partida — o motorista entrega e o app aprende a trilha na
        // primeira viagem. Fora do município é ponto errado com cara de certo,
        // e o ponto que o Admin descartou também não volta (ver `desfecho.ts`).
        const d = await buscarPonto(geocodificador, cliente.enderecoFiscal, cliente.pontoDescartado);
        if (d.tipo === 'ponto') {
          achados.push({ id, coordenada: d.coordenada, precisa: d.precisa, endereco: cliente.enderecoFiscal });
        } else if (d.tipo === 'sem-resultado') {
          resultado.semResultado += 1;
          falhas.push({ id, chave });
        } else {
          // Falha PASSAGEIRA: nada se grava. A marca de "sem resultado" aqui
          // foi o defeito — um timeout (ou a cota estourada) virava endereço
          // inexistente para sempre, e nenhum clique o buscava de novo.
          resultado.falhas += 1;
          if (!falha || (d.pararLote && !falha.parouLote)) falha = { motivo: d.motivo, parouLote: d.pararLote };
        }
      }),
    );
  }
  // Falha não é resolução: quando NADA se resolveu (`processados` zero) o laço
  // do painel para em vez de girar contra a Google fora do ar. E o motivo vai
  // junto — sem ele, a Google recusando tudo aparecia como "concluída".
  resultado.processados -= resultado.falhas;
  if (falha) resultado.falha = falha;

  // Ponto "exato" que cai em cima de outro cliente de endereço diferente é o
  // centro da cidade ou da rua (ver `pontoRepetido.ts`): vai como aproximado,
  // e o outro também, se era "exato".
  const vizinhos =
    achados.length > 0 ? await repo.clientesNasLatitudes(achados.map((a) => a.coordenada.lat)) : [];
  const idsAchados = new Set(achados.map((a) => a.id));
  const repetidos = pontosRepetidos([
    ...achados.map((a) => ({ id: a.id, coordenada: a.coordenada, enderecoFiscal: a.endereco })),
    ...vizinhos.filter((v) => !idsAchados.has(v.id)),
  ]);
  const exato = (a: (typeof achados)[number]) => a.precisa && !repetidos.has(a.id);

  const alteracoes: Array<{ id: string; seStatus: StatusMapeamento[]; dados: Partial<Cliente> }> = [
    // Só em quem AINDA está sem ponto: um pin confirmado em campo nos 10–20 s do
    // lote era sobrescrito pelo palpite da busca.
    ...achados.map((a) => ({
      id: a.id,
      seStatus: ['nao_mapeado'] as StatusMapeamento[],
      dados: {
        coordenada: a.coordenada,
        statusMapeamento: exato(a) ? 'geocodificado' : 'aproximado',
        buscaSemResultado: null,
      } satisfies Partial<Cliente>,
    })),
    ...vizinhos
      .filter((v) => repetidos.has(v.id) && v.statusMapeamento === 'geocodificado')
      .map((v) => ({
        id: v.id,
        seStatus: ['geocodificado'] as StatusMapeamento[],
        dados: { statusMapeamento: 'aproximado' } satisfies Partial<Cliente>,
      })),
    ...falhas.map((f) => ({
      id: f.id,
      seStatus: ['nao_mapeado'] as StatusMapeamento[],
      dados: { buscaSemResultado: { chave: f.chave, em: agora } } satisfies Partial<Cliente>,
    })),
  ];
  const pulados = new Set(await repo.atualizarClientesSe(alteracoes));
  for (const a of achados) {
    // Pulado = ganhou ponto por outro caminho no meio; o pedido segue esse.
    comPonto.add(a.id);
    if (pulados.has(a.id)) continue;
    if (exato(a)) resultado.geocodificados += 1;
    else resultado.aproximados += 1;
  }

  // Os pedidos que esperavam esse ponto saem de "pendente de mapeamento" na
  // mesma leva — senão ficariam parados apontando para um cliente que já tem
  // coordenada, e só a montagem da rota reclamaria.
  const promovidos: Array<{ id: string; statusEsperado: 'pendente_de_mapeamento'; dados: Pedido }> = [];
  if (comPonto.size > 0) {
    for (const { id, ...pedido } of await repo.pedidosComStatus('pendente_de_mapeamento')) {
      if (!comPonto.has(pedido.clienteId)) continue;
      promovidos.push({
        id,
        statusEsperado: 'pendente_de_mapeamento',
        dados: { ...pedido, status: statusForaDeRota(pedido, true) },
      });
    }
  }

  // Condicional: entre a leitura e aqui o pedido pode ter saído como exceção
  // numa rota, ou sido apagado — um `set` cego o desfaria.
  await repo.atualizarPedidosSeStatus(promovidos);
  return resultado;
}
