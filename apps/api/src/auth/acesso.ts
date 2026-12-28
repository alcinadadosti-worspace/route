/**
 * Acesso do escritório por CD (28/12/2026): a conta de Penedo vê e mexe só no
 * que é de Penedo, a de Palmeira só no de Palmeira, e a GERAL vê os dois. O
 * CD mora no custom claim `cd`, ao lado do `papel` — a mesma fonte que as
 * rules leem, e que o usuário não consegue trocar sozinho.
 */

/** O id do CD é chave de `config/cds` ('penedo', 'palmeira'). */
const FORMATO_CD = /^[a-z0-9_-]{1,40}$/;

/**
 * Lê o claim. Ausente = conta geral (é como todas as contas eram antes da
 * divisão). Presente e torto = `undefined`, e quem chama NEGA: tratar claim
 * ilegível como "geral" abriria os dois CDs justo para a conta mal configurada.
 */
export function cdDoClaim(valor: unknown): string | null | undefined {
  if (valor === undefined || valor === null) return null;
  return typeof valor === 'string' && FORMATO_CD.test(valor) ? valor : undefined;
}

/**
 * Os claims a gravar na conta. `cd` undefined = não foi dito, e fica o que já
 * estava: o `criar-usuario` é rodado para TROCAR SENHA, e regravar só o papel
 * transformaria a conta de um CD em conta geral sem ninguém perceber.
 * Motorista não leva CD no claim: o que ele vê sai das rotas dele.
 */
export function claimsDaConta(
  anteriores: Record<string, unknown> | undefined,
  papel: string,
  cd: string | null | undefined,
): Record<string, unknown> {
  const { cd: cdAnterior, papel: _papel, ...outros } = anteriores ?? {};
  const novo = cd === undefined ? cdAnterior : cd;
  return { ...outros, papel, ...(papel !== 'motorista' && novo != null ? { cd: novo } : {}) };
}
