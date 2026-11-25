import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Cliente } from '@rota/shared';
import { clientesAReler, clientesDaRota, fundirClientes } from './clientesFrescos.js';

const parada = (clienteId: string) => ({ clienteId }) as never;

test('a recarga parcial relê os clientes dos pedidos ativos e das rotas ABERTAS', () => {
  const pedidos = [{ clienteId: 'a' }, { clienteId: 'b' }, { clienteId: 'a' }];
  const rotas = [
    { status: 'publicada', paradas: [parada('c')], excecoes: [parada('d')] },
    { status: 'concluida', paradas: [parada('z')] },
  ] as never;
  assert.deepEqual(clientesAReler(pedidos, rotas).sort(), ['a', 'b', 'c', 'd']);
  assert.deepEqual(clientesDaRota({ paradas: [parada('x'), parada('x')], excecoes: [parada('y')] } as never), ['x', 'y']);
});

test('os relidos entram por cima; sem nenhum, a tela fica como está', () => {
  const atuais = { a: { nome: 'VELHA', telefone: null } as unknown as Cliente };
  assert.equal(fundirClientes(atuais, []), atuais);
  const novo = fundirClientes(atuais, [{ id: 'a', nome: 'ANA', telefone: '+5582999990000' } as never]);
  assert.equal(novo.a?.telefone, '+5582999990000');
  assert.equal((novo.a as { id?: string }).id, undefined, 'o id não entra no cliente');
});
