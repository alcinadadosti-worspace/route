export type QuemRecebeu = 'cliente' | 'familiar' | 'vizinho' | 'outro';
export const OPCOES_QUEM: QuemRecebeu[] = ['cliente', 'familiar', 'vizinho', 'outro'];
export const ROTULO_QUEM: Record<Exclude<QuemRecebeu, 'cliente'>, string> = {
  familiar: 'Familiar',
  vizinho: 'Vizinho(a)',
  outro: '✏ Outra pessoa',
};

/**
 * O texto gravado em `recebidoPor` (o mesmo campo de antes: painel, recibo e
 * rules não mudam). A cliente vai com o nome do cadastro em letra de nome
 * próprio; "Outra pessoa" sem nada digitado é o mesmo que não dizer.
 */
export function textoDeQuemRecebeu(quem: QuemRecebeu | null, nomeCliente: string, outraPessoa: string): string | null {
  if (quem === 'cliente') return nomeProprio(nomeCliente) || null;
  if (quem === 'familiar') return 'Familiar';
  if (quem === 'vizinho') return 'Vizinho(a)';
  if (quem === 'outro') return outraPessoa.trim().slice(0, 100) || null;
  return null;
}

function nomeProprio(nome: string): string {
  return nome
    .trim()
    .toLocaleLowerCase('pt-BR')
    .split(/\s+/)
    .map((p) => (['da', 'de', 'do', 'das', 'dos', 'e'].includes(p) ? p : p.charAt(0).toLocaleUpperCase('pt-BR') + p.slice(1)))
    .join(' ')
    .slice(0, 100);
}
