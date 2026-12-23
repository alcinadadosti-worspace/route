import type { GeoPonto } from '@rota/shared';

/**
 * Câmera da navegação "seguindo": inclinada e girada para a frente do
 * caminhão, como os apps de GPS de carro. Até 23/12/2026 o mapa ficava com o
 * norte para cima, enquadrando você e o destino, e a posição era uma bolinha
 * azul — o motorista não sabia para que lado estava indo nem qual rua era a
 * da frente (pedido dele no primeiro dia de uso).
 *
 * O veículo fica no terço de baixo da tela (padding em cima), para sobrar
 * estrada à frente. Sem rumo conhecido (parado, sem bússola), a câmera mantém
 * o giro que tinha — girar para o norte a cada parada no semáforo desorienta.
 */
export const INCLINACAO_SEGUINDO = 55;

export interface CameraSeguindo {
  center: [number, number];
  bearing: number;
  pitch: number;
  zoom: number;
  padding: { top: number; bottom: number; left: number; right: number };
}

export function cameraSeguindo(e: {
  posicao: GeoPonto;
  /** Último rumo válido, em graus (0 = norte); null = mantém o giro atual. */
  rumo: number | null;
  giroAtual: number;
  /** Perto do destino, no caminho de terra: mais perto do chão. */
  modoTrilha: boolean;
  alturaDaTelaPx: number;
}): CameraSeguindo {
  return {
    center: [e.posicao.lng, e.posicao.lat],
    bearing: e.rumo ?? e.giroAtual,
    pitch: INCLINACAO_SEGUINDO,
    zoom: e.modoTrilha ? 17.5 : 16.5,
    padding: { top: Math.round(Math.max(0, e.alturaDaTelaPx) * 0.4), bottom: 0, left: 0, right: 0 },
  };
}

/** Rumo utilizável: número finito, normalizado em [0, 360). Outro valor → null. */
export function rumoValido(rumo: number | null | undefined): number | null {
  if (rumo == null || !Number.isFinite(rumo)) return null;
  return ((rumo % 360) + 360) % 360;
}
