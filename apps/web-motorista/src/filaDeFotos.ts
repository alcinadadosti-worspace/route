import { useSyncExternalStore } from 'react';

/**
 * O que está parado no aparelho esperando subir, e por quê. A fila de fotos
 * engolia toda falha em silêncio: "sobe quando houver rede" era a única frase
 * da tela, mesmo com rede e o servidor recusando — e ninguém, nem o motorista
 * nem o escritório, tinha como saber que a foto não ia chegar.
 */
export interface FilaDeFotos {
  /** clienteId de cada fachada que ainda não subiu. */
  fachadas: string[];
  /** Quantos comprovantes ainda não subiram. */
  comprovantes: number;
  enviando: boolean;
  /** A última falha de envio de cada fila, já em português. */
  erroFachada: string | null;
  erroComprovante: string | null;
}

let estado: FilaDeFotos = {
  fachadas: [],
  comprovantes: 0,
  enviando: false,
  erroFachada: null,
  erroComprovante: null,
};
const ouvintes = new Set<() => void>();

export function filaDeFotosAtual(): FilaDeFotos {
  return estado;
}

export function atualizarFilaDeFotos(mudanca: Partial<FilaDeFotos>): void {
  estado = { ...estado, ...mudanca };
  for (const ouvinte of ouvintes) ouvinte();
}

function assinar(ouvinte: () => void): () => void {
  ouvintes.add(ouvinte);
  return () => ouvintes.delete(ouvinte);
}

export function useFilaDeFotos(): FilaDeFotos {
  return useSyncExternalStore(assinar, filaDeFotosAtual);
}

export function textoDaFila(f: FilaDeFotos): string | null {
  const n = f.fachadas.length + f.comprovantes;
  if (n === 0) return null;
  return n === 1 ? '1 foto esperando envio' : `${n} fotos esperando envio`;
}

function codigoDe(erro: unknown): string {
  const e = erro as { code?: unknown; name?: unknown } | null | undefined;
  if (typeof e?.code === 'string') return e.code;
  return typeof e?.name === 'string' ? e.name : 'desconhecido';
}

/**
 * Por que o ENVIO falhou. O código vai junto de propósito: o motorista manda
 * o print, e é ele que diz ao escritório o que houve.
 */
export function textoDoErroDeEnvio(erro: unknown): string {
  const codigo = codigoDe(erro);
  const frase =
    {
      'storage/retry-limit-exceeded': 'A internet está fraca e o envio não terminou.',
      'storage/unauthorized': 'O servidor recusou a foto. Avise o escritório.',
      'permission-denied': 'A foto subiu, mas o servidor recusou ligá-la à cliente. Avise o escritório.',
      'storage/unauthenticated': 'Sua conta saiu. Entre de novo no app.',
      'storage/quota-exceeded': 'O espaço de fotos do sistema acabou. Avise o escritório.',
    }[codigo] ?? 'O envio da foto falhou.';
  return `${frase} (${codigo})`;
}

/** Por que a foto não ficou guardada NESTE aparelho. */
export function textoDoErroAoGuardar(erro: unknown): string {
  const codigo = codigoDe(erro);
  const frase =
    {
      QuotaExceededError: 'O celular está sem espaço. Libere espaço e tente de novo.',
      InvalidStateError: 'O celular não conseguiu ler esta foto. Tente outra.',
      EncodingError: 'O celular não conseguiu ler esta foto. Tente outra.',
      NotReadableError: 'O celular não conseguiu ler esta foto. Tente outra.',
      TypeError: 'O navegador deste celular não guarda fotos. Atualize o Chrome.',
    }[codigo] ?? 'Não deu para guardar a foto. Tente de novo.';
  return `${frase} (${codigo})`;
}
