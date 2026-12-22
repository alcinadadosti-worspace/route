import type { Pedido } from '@rota/shared';

type PedidoComId = { id: string } & Pedido;

/**
 * Os cartões de "endereço do cadastro mudou", UM por cliente. A pergunta é do
 * cliente (o ponto dele sobrevive à mudança?), e responder qualquer nota libera
 * todas as dela presas pela mesma pergunta. Um cartão por nota mostrou, no
 * romaneio de 21/12/2026, três cartões iguais da mesma revendedora; o Admin
 * respondeu um e os três sumiram juntos — parecia que a tela tinha perdido as
 * decisões.
 *
 * Cartão de endereço de ENTREGA (seção 8.4) continua por nota: a escolha ali é
 * do pedido, não do cliente. Ordem: a da lista, pela primeira nota de cada um.
 */
export type CartaoDeEndereco =
  | { tipo: 'entrega'; pedido: PedidoComId }
  | { tipo: 'mudanca'; pedido: PedidoComId; notas: PedidoComId[] };

export function cartoesDeEndereco(pedidos: PedidoComId[]): CartaoDeEndereco[] {
  const cartoes: CartaoDeEndereco[] = [];
  const mudancaDoCliente = new Map<string, Extract<CartaoDeEndereco, { tipo: 'mudanca' }>>();
  for (const pedido of pedidos) {
    // A pergunta da entrega vem primeiro; `usarEnderecoEntrega` definido
    // significa que ela já foi respondida e sobrou a do cadastro.
    if (pedido.enderecoEntrega && pedido.usarEnderecoEntrega === undefined) {
      cartoes.push({ tipo: 'entrega', pedido });
    } else if (pedido.enderecoAnterior) {
      const ja = mudancaDoCliente.get(pedido.clienteId);
      if (ja) {
        ja.notas.push(pedido);
      } else {
        const cartao = { tipo: 'mudanca' as const, pedido, notas: [pedido] };
        mudancaDoCliente.set(pedido.clienteId, cartao);
        cartoes.push(cartao);
      }
    }
  }
  return cartoes;
}
