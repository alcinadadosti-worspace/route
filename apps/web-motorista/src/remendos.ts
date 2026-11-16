import type { ExcecaoRota, ParadaRota } from '@rota/shared';

/**
 * Campos de parada que o app ACABOU de gravar e que a tela ainda não recebeu de
 * volta do snapshot.
 *
 * O doc da rota carrega o array `paradas` inteiro, e toda escrita de campo
 * (confirmação, chegada, aviso, recibo) parte do array que está na tela. Entre
 * gravar e o snapshot voltar — IndexedDB, `onSnapshot`, render do React: alguns
 * milissegundos — uma segunda escrita montada do array velho desfazia a
 * primeira. Sintoma (reproduzido em simulação): duas clientes na mesma casa,
 * GPS frio, as duas confirmações esperando o MESMO fix; o fix acorda as duas no
 * mesmo instante, a segunda grava a primeira de volta como "a entregar" — com o
 * pedido e o registro de entrega já `entregue`, e a baixa do painel recusando a
 * parada (409) porque o pedido não está mais `em_rota`.
 *
 * O remendo vale só até a escrita aparecer no array de onde se está montando a
 * próxima. A poda é PREGUIÇOSA de propósito, feita sobre o mesmo array que será
 * gravado: podar quando o snapshot chega (no `onSnapshot`) reabriria a janela —
 * o snapshot já tem a escrita, mas a tela (`rotaAtualRef`) só a tem depois do
 * render.
 */
export type CamposDeCampo = Partial<
  Pick<ParadaRota, 'status' | 'recebidoPor' | 'confirmadaEm' | 'chegouEm' | 'avisadoEm' | 'reciboEnviadoEm'>
>;

export interface Remendo {
  campos: CamposDeCampo;
  emMs: number;
}

/** Remendos de UMA rota, por pedidoId. */
export type Remendos = ReadonlyMap<string, Remendo>;

/**
 * Teto de vida do remendo. O snapshot local volta em milissegundos; passado
 * isto, o que está na tela é a verdade — inclusive uma mudança do escritório
 * no mesmo campo, que um remendo eterno sobrescreveria.
 */
export const VALIDADE_REMENDO_MS = 30_000;

function refletido(parada: ParadaRota, campos: CamposDeCampo): boolean {
  return (Object.keys(campos) as Array<keyof CamposDeCampo>).every(
    (campo) => (parada[campo] ?? null) === (campos[campo] ?? null),
  );
}

/**
 * As paradas como o app as gravou por último: o array recebido, com os remendos
 * ainda não refletidos por cima. Devolve também os remendos que continuam
 * valendo — os já refletidos, vencidos ou de parada que saiu da rota caem.
 */
export function aplicarRemendos(
  paradas: ParadaRota[],
  remendos: Remendos,
  agoraMs: number,
): { paradas: ParadaRota[]; restantes: Map<string, Remendo> } {
  const { paradas: saida, restantes } = aplicarRemendosNaRota(paradas, [], remendos, agoraMs);
  return { paradas: saida, restantes };
}

/**
 * Os remendos sobre as paradas E as exceções, que o app também confirma. Uma
 * passada só, com um `restantes` só: aplicar em duas chamadas separadas
 * descartaria, em cada uma, o remendo do outro array como "parada que saiu".
 */
export function aplicarRemendosNaRota(
  paradas: ParadaRota[],
  excecoes: ExcecaoRota[],
  remendos: Remendos,
  agoraMs: number,
): { paradas: ParadaRota[]; excecoes: ExcecaoRota[]; restantes: Map<string, Remendo> } {
  const restantes = new Map<string, Remendo>();
  if (remendos.size === 0) return { paradas, excecoes, restantes };
  return {
    paradas: paradas.map((p) => remendar(p, remendos, agoraMs, restantes)),
    excecoes: excecoes.map((e) => remendar(e, remendos, agoraMs, restantes)),
    restantes,
  };
}

function remendar<P extends ParadaRota | ExcecaoRota>(
  parada: P,
  remendos: Remendos,
  agoraMs: number,
  restantes: Map<string, Remendo>,
): P {
  const remendo = remendos.get(parada.pedidoId);
  if (!remendo) return parada;
  const idade = agoraMs - remendo.emMs;
  // Relógio que andou para trás também vence: um remendo que nunca expira
  // é pior que perder a proteção num instante raro.
  if (idade < 0 || idade > VALIDADE_REMENDO_MS) return parada;
  if (refletido(parada as ParadaRota, remendo.campos)) return parada;
  restantes.set(parada.pedidoId, remendo);
  return { ...parada, ...remendo.campos };
}

/** Anota o que acabou de ser gravado numa parada (somando ao que ainda não voltou). */
export function anotarRemendo(
  remendos: Remendos,
  pedidoId: string,
  campos: CamposDeCampo,
  agoraMs: number,
): Map<string, Remendo> {
  const novos = new Map(remendos);
  const anterior = remendos.get(pedidoId);
  novos.set(pedidoId, { campos: { ...(anterior?.campos ?? {}), ...campos }, emMs: agoraMs });
  return novos;
}
