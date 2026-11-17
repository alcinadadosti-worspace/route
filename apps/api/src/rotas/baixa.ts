import { aplicarBaixas, voltaParaAFila, type BaixaPedida, type Pedido, type Rota } from '@rota/shared';
import { FORMATO_ROTA_ID } from './comum.js';
import { reconciliarComEntregas } from './reconciliar.js';
import type { Repositorio } from '../db/repositorio.js';

/**
 * Baixa da rota pelo painel (rota em PDF, motorista sem o app). A regra de
 * quais paradas mudam é pura (`aplicarBaixas`, no shared); aqui fica o que
 * depende do banco: conferir que cada pedido ainda é desta rota e decidir para
 * onde volta o que não foi entregue.
 *
 * Tudo numa transação: a rota e os pedidos mudam juntos ou não mudam. Uma
 * baixa pela metade deixaria a parada "entregue" com o pedido ainda `em_rota`,
 * e a montagem e o acompanhamento passariam a contar histórias diferentes.
 */

export type ResultadoDaBaixa =
  | { ok: true; rota: Rota; entregues: string[]; devolvidos: string[] }
  | { ok: false; status: number; erro: string };

export async function darBaixa(
  repo: Repositorio,
  rotaId: string,
  baixas: BaixaPedida[],
  quem: string,
  agora: Date = new Date(),
): Promise<ResultadoDaBaixa> {
  if (!FORMATO_ROTA_ID.test(rotaId ?? '')) {
    return { ok: false, status: 404, erro: 'Rota não encontrada' };
  }

  // O motorista confirmou ENTREGUE no app, mas a confirmação não entrou na
  // parada (recusada ao voltar a rede, rota fechada sem sinal): a parada
  // mostra "em rota" e o escritório, sem notícia dela, dava baixa "não
  // entregue" — o pedido voltava à fila e a mercadoria entregue saía de novo.
  // O registro de entrega é imutável e é a verdade; só se lê quando há "não
  // entregue" na baixa (uma consulta por rota).
  const entregueNoApp = new Set<string>();
  if (Array.isArray(baixas) && baixas.some((b) => b?.resultado === 'nao_entregue')) {
    const ultima = new Map<string, string>();
    const registros = await repo.listarEntregasDaRota(rotaId);
    for (const e of [...registros].sort((a, b) => a.confirmadaEm.localeCompare(b.confirmadaEm))) {
      ultima.set(e.pedidoId, e.resultado);
    }
    for (const [pedidoId, resultado] of ultima) if (resultado === 'entregue') entregueNoApp.add(pedidoId);
  }

  let reconciliar = false;
  const r = await repo.transacaoNaRota<ResultadoDaBaixa>(rotaId, async (rota, ler) => {
    const aplicada = aplicarBaixas(rota, baixas, { em: agora.toISOString(), por: quem });
    if (!aplicada.ok) return { gravar: false, resultado: { ok: false, status: 422, erro: aplicada.erro } };
    const contraOApp = aplicada.naoEntregues.filter((id) => entregueNoApp.has(id));
    if (contraOApp.length > 0) {
      reconciliar = true;
      const nomes = [...rota.paradas, ...(rota.excecoes ?? [])]
        .filter((p) => contraOApp.includes(p.pedidoId))
        .map((p) => p.nome);
      return {
        gravar: false,
        resultado: {
          ok: false,
          status: 409,
          erro:
            `${nomes.join(', ')}: o motorista confirmou ENTREGUE pelo app — a confirmação tinha ficado de fora ` +
            'da rota e agora entrou. Nada foi gravado; atualize a tela e confira com ele antes de dar baixa.',
        },
      };
    }

    // Leituras em paralelo: em série, a baixa de uma rota com centenas de
    // exceções seguraria a transação (e os pedidos dela) por meio minuto.
    const ids = [...aplicada.entregues, ...aplicada.naoEntregues];
    const lidos = await Promise.all(ids.map((id) => ler.pedido(id)));
    const clientes = await Promise.all(
      aplicada.naoEntregues.map((id, i) => {
        const pedido = lidos[aplicada.entregues.length + i];
        return pedido ? ler.cliente(pedido.clienteId) : null;
      }),
    );

    const pedidos: Record<string, Partial<Pedido>> = {};
    for (const [i, id] of ids.entries()) {
      const pedido = lidos[i];
      // A parada diz que o pedido é desta rota; o pedido tem de concordar. Se
      // não concorda (apagado, ou movido por um caminho que esqueceu a parada),
      // gravar seria mexer no pedido de OUTRA rota — recusa tudo.
      if (!pedido || pedido.status !== 'em_rota' || pedido.rotaId !== rotaId) {
        return {
          gravar: false,
          resultado: {
            ok: false,
            status: 409,
            erro: `${pedido ? `Nota ${pedido.numeroNota}` : `Pedido ${id}`} não está mais nesta rota — atualize a tela`,
          },
        };
      }
      if (i < aplicada.entregues.length) {
        pedidos[id] = { status: 'entregue' };
      } else {
        const cliente = clientes[i - aplicada.entregues.length];
        // Com o endereço em revisão (o cliente mudou com o caminhão na rua),
        // volta para a aba Decisões — "pronto" otimizava a próxima rota no
        // ponto do endereço ANTIGO e imprimia o NOVO.
        const volta = voltaParaAFila(pedido, cliente);
        pedidos[id] = {
          status: volta.status,
          ...(volta.enderecoAnterior ? { enderecoAnterior: volta.enderecoAnterior } : {}),
          rotaId: null,
          voltouDeRota: { rotaId, data: rota.data },
        };
      }
    }

    return {
      gravar: true,
      rota: aplicada.rota,
      pedidos,
      resultado: {
        ok: true,
        rota: aplicada.rota,
        entregues: aplicada.entregues,
        devolvidos: aplicada.naoEntregues,
      },
    };
  });

  // A recusa traz a confirmação do app para a rota: atualizada, a tela mostra
  // a parada entregue em vez do botão de baixa.
  if (reconciliar) await reconciliarComEntregas(repo, rotaId);
  return r ? r.resultado : { ok: false, status: 404, erro: 'Rota não encontrada' };
}
