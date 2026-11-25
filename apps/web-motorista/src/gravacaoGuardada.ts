import type { PontoTrilha } from '@rota/shared';

/**
 * A gravação do caminho de uma parada, guardada no aparelho a cada ponto.
 *
 * O gravador vivia só na memória da página, e o Android mata o PWA ao abrir o
 * WhatsApp — e o "📣 Avisar que estou chegando" aparece justamente a menos de
 * 2 km do destino, no trecho de terra que está sendo gravado. Na volta a
 * gravação recomeçava do zero, e a trilha salva no pin começava no meio da
 * estrada. Agora a tela da mesma parada retoma de onde parou.
 *
 * Velha demais não volta: a página que morreu ontem não emenda no caminho de
 * hoje (uma reta de quilômetros no meio da trilha).
 */
const CHAVE = (rotaId: string, pedidoId: string) => `trilha:gravando:${rotaId}:${pedidoId}`;
export const IDADE_MAXIMA_GRAVACAO_MS = 2 * 60 * 60_000;

interface Guardada {
  pontos: PontoTrilha[];
  iniciadaEm: string;
  /** Última vez que foi guardada (ms). */
  em: number;
}

export function lerGravacao(
  rotaId: string,
  pedidoId: string,
  agoraMs: number = Date.now(),
): { pontos: PontoTrilha[]; iniciadaEm: string } | null {
  try {
    const g = JSON.parse(localStorage.getItem(CHAVE(rotaId, pedidoId)) ?? 'null') as Partial<Guardada> | null;
    if (!g || !Array.isArray(g.pontos) || typeof g.iniciadaEm !== 'string' || typeof g.em !== 'number') return null;
    if (agoraMs - g.em > IDADE_MAXIMA_GRAVACAO_MS) return null;
    const pontos = g.pontos.filter(
      (p): p is PontoTrilha =>
        !!p && [p.lat, p.lng, p.precisaoM, p.t].every((n) => typeof n === 'number' && Number.isFinite(n)),
    );
    return { pontos, iniciadaEm: g.iniciadaEm };
  } catch {
    return null;
  }
}

export function guardarGravacao(
  rotaId: string,
  pedidoId: string,
  estado: { pontos: PontoTrilha[]; iniciadaEm: string },
  agoraMs: number = Date.now(),
): void {
  try {
    localStorage.setItem(CHAVE(rotaId, pedidoId), JSON.stringify({ ...estado, em: agoraMs }));
  } catch {
    // Sem armazenamento (ou cheio), a gravação vale enquanto a página viver.
  }
}

export function apagarGravacao(rotaId: string, pedidoId: string): void {
  try {
    localStorage.removeItem(CHAVE(rotaId, pedidoId));
  } catch {
    // Nada a fazer.
  }
}
