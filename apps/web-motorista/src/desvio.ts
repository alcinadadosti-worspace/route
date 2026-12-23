/**
 * O motorista saiu do caminho desenhado? Geometria já medida (`desvioM`,
 * distância ao traçado); aqui fica só a decisão, que roda offline.
 *
 * O limiar soma a imprecisão da leitura: com ±30 m, estar a 50 m da linha
 * pode ser só o GPS. Antes um limiar fixo de 150 m cobria isso com folga — e
 * não via a rua paralela de uma cidade, a 50–100 m (22/12/2026: a linha
 * amarela ficava na rua errada).
 */
export function foraDoTracado(e: {
  desvioM: number | null;
  precisaoM: number | null;
  desvioMinimoM: number;
  /** Leitura de rede (±km) não decide nada (`PRECISAO_MAXIMA_CHEGADA_M`). */
  precisaoMaximaM: number;
}): boolean {
  if (e.desvioM == null || e.precisaoM == null) return false;
  if (e.precisaoM > e.precisaoMaximaM) return false;
  return e.desvioM > Math.max(e.desvioMinimoM, e.precisaoM + 25);
}

/** Leituras seguidas fora do traçado antes de pedir rota nova: um salto de GPS não basta. */
export const LEITURAS_PARA_DESVIO = 3;
/**
 * Intervalo mínimo entre dois recálculos. Era 1 minuto: errar de novo logo
 * depois do primeiro recálculo (a rua nova também não era a certa) deixava a
 * linha velha na tela esse tempo todo. O OSRM responde em menos de 1 s.
 */
export const INTERVALO_RECALCULO_MS = 15_000;
