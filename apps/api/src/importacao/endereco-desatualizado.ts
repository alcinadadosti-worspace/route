import type { Repositorio } from '../db/repositorio.js';

/**
 * Tira o cliente da lista "endereço desatualizado, descoberto em campo". O
 * local confirmado pelo motorista NÃO muda — só some a comparação com o ponto
 * do endereço antigo, que era o que punha o cliente na lista.
 */
export async function dispensarEnderecoDesatualizado(
  repo: Repositorio,
  clienteId: string,
): Promise<{ ok: true } | { ok: false; status: number; erro: string }> {
  const cliente = await repo.obterCliente(clienteId);
  if (!cliente) return { ok: false, status: 404, erro: 'Cliente não encontrado' };
  if (cliente.pontoDoEndereco) await repo.atualizarCliente(clienteId, { pontoDoEndereco: null });
  return { ok: true };
}
