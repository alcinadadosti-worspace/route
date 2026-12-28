/**
 * O pedido da foto da fachada, guardado no aparelho.
 *
 * Vivia só no estado da tela, e o Android mata o PWA ao abrir a CÂMERA (como
 * mata no WhatsApp do recibo). Em 28/12/2026, em Palmeira, o motorista
 * fotografou três fachadas, o app voltou "normalmente", com a entrega
 * concluída, e nenhuma foto chegou: a hipótese é que a página que receberia o
 * arquivo já não existia. A foto daquela câmera não tem como ser recuperada; o
 * que dá é lembrar o pedido, dizer o que houve e oferecer a galeria.
 */
export interface FachadaPendente {
  /** De quem é o pedido: o aparelho pode trocar de motorista. */
  uid: string;
  clienteId: string;
  nome: string;
  /**
   * Até onde chegou — é o que diz, na volta, ONDE a página morreu: com a
   * câmera aberta, ou depois, preparando a foto (memória do aparelho).
   */
  fase: 'pedir' | 'camera' | 'guardando';
  emMs: number;
}

const CHAVE = 'foto:fachadaPendente';
/** Pedido velho não volta: horas depois ele está na frente de outra casa. */
export const IDADE_MAXIMA_PENDENTE_MS = 2 * 60 * 60_000;

export function lerFachadaPendente(agoraMs: number = Date.now()): FachadaPendente | null {
  try {
    const p = JSON.parse(localStorage.getItem(CHAVE) ?? 'null') as Partial<FachadaPendente> | null;
    if (
      !p ||
      typeof p.uid !== 'string' ||
      typeof p.clienteId !== 'string' ||
      typeof p.nome !== 'string' ||
      typeof p.emMs !== 'number' ||
      (p.fase !== 'pedir' && p.fase !== 'camera' && p.fase !== 'guardando') ||
      agoraMs - p.emMs > IDADE_MAXIMA_PENDENTE_MS
    ) {
      return null;
    }
    return { uid: p.uid, clienteId: p.clienteId, nome: p.nome, fase: p.fase, emMs: p.emMs };
  } catch {
    return null;
  }
}

export function gravarFachadaPendente(p: Omit<FachadaPendente, 'emMs'>, agoraMs: number = Date.now()): void {
  try {
    localStorage.setItem(CHAVE, JSON.stringify({ ...p, emMs: agoraMs }));
  } catch {
    // Sem armazenamento, o pedido vale enquanto a página viver.
  }
}

/**
 * Com `clienteId`, só apaga se o pedido é DELA: a foto da anterior, que
 * termina de ser guardada agora, não leva junto o pedido da próxima.
 */
export function apagarFachadaPendente(clienteId?: string): void {
  try {
    if (clienteId !== undefined && lerFachadaPendente()?.clienteId !== clienteId) return;
    localStorage.removeItem(CHAVE);
  } catch {
    // Nada a fazer.
  }
}

/**
 * O que dizer ao motorista quando o pedido volta com o app reaberto. "Se você
 * já tirou": cancelar a câmera deixa a mesma marca, e o app não sabe a diferença.
 */
export function textoDaRetomada(fase: FachadaPendente['fase']): string | null {
  if (fase === 'camera') {
    return (
      'O celular fechou o app com a câmera aberta. Se você já tirou a foto, ela NÃO ficou guardada. ' +
      'Tire pela câmera do celular, fora do app, e toque em "Escolher da galeria".'
    );
  }
  if (fase === 'guardando') {
    return (
      'O app fechou enquanto preparava a foto, e ela NÃO ficou guardada — costuma ser falta de memória. ' +
      'Feche os outros aplicativos e tente de novo; se repetir, diminua a resolução da câmera.'
    );
  }
  return null;
}
