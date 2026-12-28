/** Regras puras da câmera dentro do app (`CameraNoApp.tsx`). */

/** Tamanho da foto com o lado maior no teto, sem nunca ampliar. */
export function dimensoesDaFoto(largura: number, altura: number, ladoMaximo: number): { largura: number; altura: number } {
  const escala = Math.min(1, ladoMaximo / Math.max(largura, altura));
  return { largura: Math.round(largura * escala), altura: Math.round(altura * escala) };
}

/**
 * Por que a câmera não abriu, e o que fazer. O código vai junto, como nas
 * outras falhas de foto: é ele que diz ao escritório o que houve, pelo print.
 */
export function textoDoErroDaCamera(erro: unknown): string {
  const nome = (erro as { name?: unknown } | null | undefined)?.name;
  const codigo = typeof nome === 'string' ? nome : 'desconhecido';
  const frase =
    {
      NotAllowedError:
        'O app está sem permissão para usar a câmera. Libere em Configurações do celular › Aplicativos › Chrome › Permissões › Câmera, e no cadeado do site.',
      NotFoundError: 'Este aparelho não mostrou nenhuma câmera ao app.',
      NotReadableError: 'Outro aplicativo está usando a câmera. Feche-o e tente de novo.',
      AbortError: 'A câmera parou de responder. Tente de novo.',
      CameraIndisponivel: 'Este navegador não abre a câmera dentro do app. Atualize o Chrome.',
      CameraParou: 'A câmera parou. Tente de novo.',
    }[codigo] ?? 'A câmera não abriu.';
  return `${frase} (${codigo})`;
}
