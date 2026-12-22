import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Pedido } from '@rota/shared';
import { cartoesDeEndereco } from './decisoesPorCliente.js';

const anterior = { logradouro: 'CONJ.EXEMPLO DAS FLORES', numero: '33 CASA', bairro: 'ZONA URBANA', municipio: 'CIDADE EXEMPLO', uf: 'AL', cep: '57290000' };
const p = (id: string, clienteId: string, extra: Partial<Pedido> = {}) =>
  ({ id, clienteId, numeroNota: Number(id), serie: 1, status: 'pendente_de_decisao', ...extra }) as { id: string } & Pedido;

test('mudança de endereço: as notas da MESMA cliente viram um cartão só (romaneio de 21/12/2026)', () => {
  const cartoes = cartoesDeEndereco([
    p('311454', 'cliente-a', { enderecoAnterior: anterior }),
    p('311500', 'outra', { enderecoAnterior: anterior }),
    p('311483', 'cliente-a', { enderecoAnterior: anterior }),
    p('312196', 'cliente-a', { enderecoAnterior: anterior }),
  ]);
  assert.equal(cartoes.length, 2);
  assert.equal(cartoes[0]!.tipo, 'mudanca');
  assert.deepEqual(cartoes[0]!.tipo === 'mudanca' && cartoes[0]!.notas.map((n) => n.id), ['311454', '311483', '312196']);
  assert.equal(cartoes[1]!.pedido.id, '311500');
});

test('endereço de ENTREGA continua um cartão por nota — a escolha é do pedido', () => {
  const entrega = { ...anterior, logradouro: 'RUA DA ENTREGA' };
  const cartoes = cartoesDeEndereco([
    p('1', 'c', { enderecoEntrega: entrega }),
    p('2', 'c', { enderecoEntrega: entrega }),
    // Entrega já respondida e sobrou a do cadastro: vai para o cartão do cliente.
    p('3', 'c', { enderecoEntrega: entrega, usarEnderecoEntrega: false, enderecoAnterior: anterior }),
    // Nenhuma das duas perguntas: não vira cartão.
    p('4', 'c'),
  ]);
  assert.deepEqual(cartoes.map((c) => `${c.tipo}:${c.pedido.id}`), ['entrega:1', 'entrega:2', 'mudanca:3']);
});
