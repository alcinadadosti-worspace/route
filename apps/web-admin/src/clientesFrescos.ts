import type { Cliente, Pedido, Rota } from '@rota/shared';

/**
 * Quais clientes a aba Rotas relê depois de uma ação (a recarga parcial).
 *
 * A parcial deixou de reler os ~1.200 clientes (b85f453), e a tela passou a
 * trabalhar com o cliente da hora em que foi aberta: o pedido da importação da
 * tarde aparecia sem nome nem cidade (fora do cartão da cidade, sem virar
 * exceção), o PDF saía sem o telefone que o Admin acabara de completar, e a
 * entrega que ensinou o local aparecia "a 3,3 km do ponto do endereço".
 *
 * Relidos: os clientes dos pedidos ATIVOS (a montagem) e das paradas das rotas
 * ABERTAS (PDF, acompanhamento). Rota concluída relê os seus quando é aberta
 * ou impressa (`clientesDaRota`).
 */
export function clientesAReler(
  pedidos: Array<Pick<Pedido, 'clienteId'>>,
  rotas: Array<Pick<Rota, 'status' | 'paradas' | 'excecoes'>>,
): string[] {
  const ids = new Set(pedidos.map((p) => p.clienteId));
  for (const r of rotas) if (r.status !== 'concluida') for (const id of clientesDaRota(r)) ids.add(id);
  return [...ids].filter(Boolean);
}

/**
 * Acima disto, reler a coleção inteira sai mais barato que buscar um por um (a
 * coleção tinha 1.171 em 17/11/2026), e a lista não estoura o teto do endpoint
 * (1.000) — a planilha do ciclo põe ~2.000 pedidos na montagem de uma vez.
 */
export const MAXIMO_POR_IDS = 400;

/** Os clientes das paradas e exceções de uma rota. */
export function clientesDaRota(rota: Pick<Rota, 'paradas' | 'excecoes'>): string[] {
  return [...new Set([...rota.paradas, ...(rota.excecoes ?? [])].map((p) => p.clienteId))].filter(Boolean);
}

/** Os relidos por cima dos que a tela tem. */
export function fundirClientes(
  atuais: Record<string, Cliente>,
  frescos: Array<{ id: string } & Cliente>,
): Record<string, Cliente> {
  if (frescos.length === 0) return atuais;
  const novo = { ...atuais };
  for (const { id, ...c } of frescos) novo[id] = c as Cliente;
  return novo;
}
