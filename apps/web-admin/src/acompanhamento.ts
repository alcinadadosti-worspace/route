import type { BaixaNoPainel, Cliente, GeoPonto, ParadaRota, Rota } from '@rota/shared';
import { distanciaEmMetros, localConfirmado } from '@rota/shared';
import { numeroPtBr } from './formatos';

/**
 * O que a busca de 20 s do acompanhamento traz de cada rota aberta (ver
 * `GET /api/acompanhamento`): só o que muda enquanto o motorista roda.
 */
export interface RotaAcompanhada {
  id: string;
  status: Rota['status'];
  concluidaEm: string | null;
  paradas: Array<{
    pedidoId: string;
    status: Rota['paradas'][number]['status'];
    avisadoEm: string | null;
    chegouEm: string | null;
    /** Ausente = API anterior a este campo: mantém o que a tela já tinha. */
    baixaNoPainel?: BaixaNoPainel | null;
  }>;
  excecoes?: Array<{
    pedidoId: string;
    status: Rota['paradas'][number]['status'];
    baixaNoPainel?: BaixaNoPainel | null;
  }>;
}

/**
 * A rota na tela com o que mudou em cima. Sem mudança, devolve o MESMO
 * objeto: o mapa do acompanhamento é recriado quando a rota muda de
 * identidade, e a fusão de cada 20 s o destruía — zoom, posição e popup
 * perdidos a cada volta.
 *
 * A marca da baixa no painel vem junto com o status. Sem ela, a baixa dada
 * NOUTRA aba chegava aqui como "entregue" sem marca — e a tela a contava como
 * confirmada pelo APP ("o motorista está confirmando esta rota pelo app").
 */
export function fundirAcompanhamento<R extends Pick<Rota, 'status' | 'concluidaEm' | 'paradas' | 'excecoes'>>(
  rota: R,
  novo: RotaAcompanhada,
): R {
  const paradaNova = new Map(novo.paradas.map((p) => [p.pedidoId, p]));
  const excecaoNova = new Map((novo.excecoes ?? []).map((e) => [e.pedidoId, e]));
  const marca = (
    atual: BaixaNoPainel | undefined,
    vinda: BaixaNoPainel | null | undefined,
  ): BaixaNoPainel | undefined => (vinda === undefined ? atual : (vinda ?? undefined));
  const marcaMudou = (atual: BaixaNoPainel | undefined, vinda: BaixaNoPainel | null | undefined) =>
    vinda !== undefined && Boolean(atual) !== Boolean(vinda);

  const mudou =
    novo.status !== rota.status ||
    novo.concluidaEm !== (rota.concluidaEm ?? null) ||
    rota.paradas.some((p) => {
      const n = paradaNova.get(p.pedidoId);
      return (
        n !== undefined &&
        (n.status !== p.status ||
          n.avisadoEm !== (p.avisadoEm ?? null) ||
          n.chegouEm !== (p.chegouEm ?? null) ||
          marcaMudou(p.baixaNoPainel, n.baixaNoPainel))
      );
    }) ||
    (rota.excecoes ?? []).some((e) => {
      const n = excecaoNova.get(e.pedidoId);
      return n !== undefined && (n.status !== e.status || marcaMudou(e.baixaNoPainel, n.baixaNoPainel));
    });
  if (!mudou) return rota;

  return {
    ...rota,
    status: novo.status,
    concluidaEm: novo.concluidaEm,
    paradas: rota.paradas.map((p) => {
      const n = paradaNova.get(p.pedidoId);
      return n
        ? {
            ...p,
            status: n.status,
            avisadoEm: n.avisadoEm,
            chegouEm: n.chegouEm,
            baixaNoPainel: marca(p.baixaNoPainel, n.baixaNoPainel),
          }
        : p;
    }),
    excecoes: rota.excecoes?.map((e) => {
      const n = excecaoNova.get(e.pedidoId);
      return n ? { ...e, status: n.status, baixaNoPainel: marca(e.baixaNoPainel, n.baixaNoPainel) } : e;
    }),
  };
}

/**
 * Paradas (e exceções) ainda "em rota" que o motorista JÁ confirmou no app —
 * há registro de entrega delas, mas a confirmação não entrou na rota (fila
 * offline recusada, rota fechada sem sinal). O acompanhamento confere isso
 * sozinho só nas rotas abertas e nas fechadas da última semana; a rota mais
 * velha, aberta para dar baixa, mostrava "em rota" o que já foi entregue.
 */
export function confirmacoesForaDaRota(
  rota: Pick<Rota, 'paradas' | 'excecoes'>,
  registroPorPedido: Record<string, { resultado?: string } | undefined>,
): number {
  return [...rota.paradas, ...(rota.excecoes ?? [])].filter((p) => {
    const registro = registroPorPedido[p.pedidoId];
    if (registro === undefined) return false;
    // E o "não entregue" dado aqui antes de o ENTREGUE do celular chegar (ele
    // estava sem sinal): a API o aplica, e o pedido sai da montagem.
    return p.status === 'em_rota' || (p.status === 'insucesso' && Boolean(p.baixaNoPainel) && registro.resultado === 'entregue');
  }).length;
}

/**
 * Onde o motorista estava ao confirmar, contra ONDE a cliente está. O ponto da
 * parada é o da publicação — para quem não tinha local confirmado, o achado
 * pelo endereço do romaneio, que pode ser da casa antiga. Medido contra ele, o
 * motorista que confirmou na porta certa (e marcou o local nessa hora)
 * aparecia "confirmado a 3336 m do ponto do cliente" — parecia longe da porta.
 * Com o local confirmado em campo, mede contra ele; sem, diz que a régua é o
 * endereço, ainda a confirmar.
 */
export function distanciaDaConfirmacao(
  posicao: GeoPonto | null | undefined,
  parada: Pick<ParadaRota, 'coordenada' | 'entregaEmOutroLocal'>,
  cliente: Pick<Cliente, 'statusMapeamento' | 'coordenada'> | undefined,
): string {
  if (!posicao) return 'sem posição (GPS indisponível na hora)';
  let alvo = parada.coordenada;
  let regua = 'do ponto do endereço (local da cliente ainda não confirmado)';
  if (parada.entregaEmOutroLocal) {
    regua = 'do local de entrega combinado';
  } else if (cliente?.coordenada && localConfirmado(cliente.statusMapeamento)) {
    alvo = cliente.coordenada;
    regua = 'do local confirmado da cliente';
  }
  const m = distanciaEmMetros(posicao, alvo);
  const quanto = m < 1000 ? `${Math.round(m)} m` : `${numeroPtBr(m / 1000)} km`;
  return `confirmado a ${quanto} ${regua}`;
}
