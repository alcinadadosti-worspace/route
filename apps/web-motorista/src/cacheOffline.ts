import { useSyncExternalStore } from 'react';

/**
 * O Firestore está guardando a fila offline no aparelho, ou só na memória?
 *
 * Quando o IndexedDB não abre (outra aba do app segurando o cache, quota
 * estourada com o aparelho cheio, navegação privada), o SDK NÃO falha: escreve
 * "Error using user provided cache. Falling back to memory cache" no console e
 * segue. Daí em diante, confirmar sem sinal "funciona" — até o app ser fechado,
 * e aí as confirmações somem. O motorista precisa saber disso; o app não pode
 * travar por isso (com rede, tudo sobe na hora).
 *
 * A detecção é pelo texto do aviso do SDK (conferido no firebase 12.16 /
 * @firebase/firestore 4.16). Se uma versão futura mudar a frase, a faixa
 * simplesmente deixa de aparecer — volta a ser o comportamento de antes, sem
 * quebrar nada.
 */
export function ehAvisoDeCacheEmMemoria(mensagem: string | null | undefined): boolean {
  return /falling back to memory cache/i.test(mensagem ?? '');
}

let emMemoria = false;
const ouvintes = new Set<() => void>();

export function marcarCacheEmMemoria(): void {
  if (emMemoria) return;
  emMemoria = true;
  for (const ouvinte of ouvintes) ouvinte();
}

function assinar(ouvinte: () => void): () => void {
  ouvintes.add(ouvinte);
  return () => ouvintes.delete(ouvinte);
}

export function useCacheEmMemoria(): boolean {
  return useSyncExternalStore(assinar, () => emMemoria, () => false);
}
