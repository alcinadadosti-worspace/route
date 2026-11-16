import {
  aplicarResultadoParada,
  type Entrega,
  type ExcecaoRota,
  type GeoPonto,
  type ParadaRota,
  type ResultadoEntrega,
  type StatusPedido,
  type StatusRota,
} from '@rota/shared';
import type { CamposDeCampo } from './remendos';

/** Acima disto a leitura é de rede, não de satélite: não serve de prova. */
export const PRECISAO_MAXIMA_CONFIRMACAO_M = 100;

/** A mesma janela do `maximumAge` de `posicaoAtual`: leitura mais velha não é "aqui". */
export const IDADE_MAXIMA_LEITURA_MS = 30_000;

/**
 * Quanto a confirmação espera o OPFS guardar a foto do comprovante. A escrita
 * leva milissegundos; o teto existe para um OPFS travado não prender o
 * motorista na porta — estourado, a entrega segue SEM foto e ele é avisado.
 */
export const PRAZO_FOTO_MS = 3000;

/**
 * Posição para o registro de entrega a partir de uma leitura que a tela JÁ tem
 * (o `watchPosition` da navegação ou da lista). Existe para o caminho que não
 * espera o GPS — destino "a mapear", sem guarda de distância: esperar o GPS
 * ali seria uma espera nova na porta, e esperar DEPOIS de gravar a rota era o
 * que perdia o registro quando o Android matava o app ao abrir o WhatsApp do
 * recibo. Leitura velha ou imprecisa vale "sem posição", como no `posicaoAtual`.
 */
export function posicaoParaRegistro(
  leitura: { lat: number; lng: number; precisaoM: number; t: number } | null | undefined,
  agoraMs: number,
): GeoPonto | null {
  if (!leitura) return null;
  if (!Number.isFinite(leitura.lat) || !Number.isFinite(leitura.lng)) return null;
  if (!(leitura.precisaoM <= PRECISAO_MAXIMA_CONFIRMACAO_M)) return null;
  const idade = agoraMs - leitura.t;
  if (!(Math.abs(idade) <= IDADE_MAXIMA_LEITURA_MS)) return null;
  return { lat: leitura.lat, lng: leitura.lng };
}

/** Nome de quem recebeu como vai para o registro: vazio é "sem nome", não "". */
export function normalizarRecebedor(nome: string | null | undefined): string | null {
  return (nome ?? '').trim() || null;
}

/**
 * Registro de entrega — imutável por regra. O caminho do comprovante só entra
 * se a foto foi GUARDADA no aparelho: depois de gravado, o registro não aceita
 * correção, e um caminho para foto que nunca vai existir é prova que não prova.
 * As chaves são exatamente as que `firestore.rules` aceita (`hasOnly`).
 */
export function montarEntrega(dados: {
  entregaId: string;
  pedidoId: string;
  rotaId: string;
  clienteId: string;
  resultado: ResultadoEntrega;
  confirmadaEm: string;
  posicao: GeoPonto | null;
  uid: string;
  recebidoPor: string | null | undefined;
  fotoGuardada: boolean;
}): Entrega {
  return {
    pedidoId: dados.pedidoId,
    rotaId: dados.rotaId,
    clienteId: dados.clienteId,
    resultado: dados.resultado,
    confirmadaEm: dados.confirmadaEm,
    posicaoConfirmacao: dados.posicao,
    gravadaPor: dados.uid,
    recebidoPor: normalizarRecebedor(dados.recebidoPor),
    comprovantePath: dados.fotoGuardada ? `entregas/${dados.entregaId}/comprovante.jpg` : null,
  };
}

/**
 * O array de paradas depois de uma confirmação, e os campos que ela mudou na
 * parada (o remendo que protege a próxima escrita até o snapshot voltar).
 */
export function paradasComResultado(
  paradas: ParadaRota[],
  pedidoId: string,
  resultado: ResultadoEntrega,
  excecoes: Array<{ status: StatusPedido }>,
  recebidoPor: string | null | undefined,
  confirmadaEm: string,
): {
  paradas: ParadaRota[];
  statusRota: Extract<StatusRota, 'em_execucao' | 'concluida'>;
  statusPedido: 'entregue' | 'insucesso';
  campos: CamposDeCampo;
} {
  const statusPedido = resultado === 'entregue' ? 'entregue' : 'insucesso';
  const { paradas: aplicadas, statusRota } = aplicarResultadoParada(paradas, pedidoId, statusPedido, excecoes);
  // O nome vai TAMBÉM para a parada: o registro de entrega é a fonte de
  // verdade, mas é o card que precisa exibi-lo e citá-lo no recibo.
  const campos: CamposDeCampo = {
    status: statusPedido,
    recebidoPor: normalizarRecebedor(recebidoPor),
    confirmadaEm,
  };
  return {
    paradas: aplicadas.map((p) => (p.pedidoId === pedidoId ? { ...p, ...campos } : p)),
    statusRota,
    statusPedido,
    campos,
  };
}

/**
 * A confirmação aplicada à rota inteira: o pedido pode ser uma PARADA ou uma
 * EXCEÇÃO (pedido sem ponto, que o app passou a confirmar na porta — é a
 * cliente que mais precisa que o motorista marque o local). Null quando o
 * pedido não está em nenhum dos dois (saiu da rota no escritório).
 */
export function resultadoNaRota(
  paradas: ParadaRota[],
  excecoes: ExcecaoRota[],
  pedidoId: string,
  resultado: ResultadoEntrega,
  recebidoPor: string | null | undefined,
  confirmadaEm: string,
): {
  paradas: ParadaRota[];
  excecoes: ExcecaoRota[];
  naExcecao: boolean;
  statusRota: Extract<StatusRota, 'em_execucao' | 'concluida'>;
  statusPedido: 'entregue' | 'insucesso';
  campos: CamposDeCampo;
} | null {
  const naParada = paradas.some((p) => p.pedidoId === pedidoId);
  const naExcecao = !naParada && excecoes.some((e) => e.pedidoId === pedidoId);
  if (!naParada && !naExcecao) return null;
  const statusPedido = resultado === 'entregue' ? 'entregue' : 'insucesso';
  const campos: CamposDeCampo = {
    status: statusPedido,
    recebidoPor: normalizarRecebedor(recebidoPor),
    confirmadaEm,
  };
  const novasParadas = naParada
    ? paradas.map((p) => (p.pedidoId === pedidoId ? { ...p, ...campos } : p))
    : paradas;
  const novasExcecoes = naExcecao
    ? excecoes.map((e) => (e.pedidoId === pedidoId ? { ...e, ...campos } : e))
    : excecoes;
  const todasResolvidas = [...novasParadas, ...novasExcecoes].every(
    (p) => p.status === 'entregue' || p.status === 'insucesso',
  );
  return {
    paradas: novasParadas,
    excecoes: novasExcecoes,
    naExcecao,
    statusRota: todasResolvidas ? 'concluida' : 'em_execucao',
    statusPedido,
    campos,
  };
}

/**
 * Atualizador de estado que fecha o formulário (comprovante, motivos de
 * insucesso) SÓ se ele for da parada que acabou de ser confirmada. Fechar
 * qualquer um apagava o comprovante da parada SEGUINTE — aberto e preenchido,
 * nome digitado e foto tirada, enquanto a anterior esperava o GPS.
 */
export function fecharSeForDaParada<T extends string | { pedidoId: string }>(
  pedidoId: string,
): (atual: T | null) => T | null {
  return (atual) => {
    if (atual == null) return null;
    const dele = typeof atual === 'string' ? atual : atual.pedidoId;
    return dele === pedidoId ? null : atual;
  };
}

/** `true` se a promessa cumpriu dentro do prazo; recusa ou estouro dão `false`. */
export function comPrazo(promessa: Promise<unknown>, prazoMs: number): Promise<boolean> {
  return new Promise((resolver) => {
    const timer = setTimeout(() => resolver(false), prazoMs);
    promessa.then(
      () => {
        clearTimeout(timer);
        resolver(true);
      },
      () => {
        clearTimeout(timer);
        resolver(false);
      },
    );
  });
}
