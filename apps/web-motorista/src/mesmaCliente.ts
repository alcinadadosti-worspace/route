import type { ExcecaoRota, ParadaRota } from '@rota/shared';

/**
 * As OUTRAS notas da mesma cliente nesta rota que ainda esperam resultado — as
 * que vão junto quando o motorista confirma uma.
 *
 * No primeiro dia de uso (22/12/2026), seis clientes tinham 2 ou 3 notas na
 * mesma rota, e o motorista confirmou nota a nota: três comprovantes seguidos,
 * o nome de quem recebeu digitado três vezes, em 7 a 38 segundos de porta. O
 * pacote é um só na mão dela; o registro também.
 *
 * Só vai junto o que está no MESMO lugar: nota com entrega em outro local
 * (seção 8.4, escolhido pelo escritório para aquele pedido) não é a mesma
 * porta. E só o que ainda não tem resultado — a já entregue ou já registrada
 * como insucesso fica como está.
 */
export function outrasNotasDaCliente(
  paradas: Array<ParadaRota | ExcecaoRota>,
  pedidoId: string,
): Array<ParadaRota | ExcecaoRota> {
  const esta = paradas.find((p) => p.pedidoId === pedidoId);
  if (!esta) return [];
  return paradas.filter(
    (p) =>
      p.pedidoId !== pedidoId &&
      p.clienteId === esta.clienteId &&
      p.status !== 'entregue' &&
      p.status !== 'insucesso' &&
      Boolean(p.entregaEmOutroLocal) === Boolean(esta.entregaEmOutroLocal),
  );
}
