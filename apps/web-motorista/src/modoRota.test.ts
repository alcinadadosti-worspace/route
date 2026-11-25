import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buscarParadas,
  gravarRotaEscolhida,
  gravarUltimaMarcacao,
  lerRotaEscolhida,
  lerUltimaMarcacao,
  maisRecente,
} from './modoRota.js';

// Nomes e ruas inventados.
const paradas = [
  { cliente: 'MARIA DO SOCORRO SILVA', endereco: 'RUA DAS FLORES, 12 — CENTRO, IGACI', rotulo: 'PARADA 07', numeroPedido: '537591218' },
  { cliente: 'MARIA JOSÉ SANTOS', endereco: 'POVOADO LAGOA, S/N — ZONA RURAL, PALMEIRA DOS ÍNDIOS', rotulo: 'PARADA 12', numeroPedido: '537591300' },
  { cliente: 'JOANA PEREIRA', endereco: 'SÍTIO BOA VISTA — ZONA RURAL, IGACI', rotulo: 'E1', numeroPedido: null, numeroNota: 291985 },
];
const nomes = (r: typeof paradas) => r.map((p) => p.cliente.split(' ')[0] + ' ' + p.cliente.split(' ')[1]);

test('sem termo, tudo', () => {
  assert.equal(buscarParadas(paradas, '').length, 3);
  assert.equal(buscarParadas(paradas, '   ').length, 3);
});

test('nome sem acento e sem caixa; cada palavra tem de aparecer', () => {
  assert.deepEqual(nomes(buscarParadas(paradas, 'maria')), ['MARIA DO', 'MARIA JOSÉ']);
  assert.deepEqual(nomes(buscarParadas(paradas, 'maria jose')), ['MARIA JOSÉ']);
  assert.deepEqual(nomes(buscarParadas(paradas, 'maria igaci')), ['MARIA DO']);
  assert.deepEqual(nomes(buscarParadas(paradas, 'sitio')), ['JOANA PEREIRA']);
});

test('número do pedido, da nota e da parada — com ou sem o zero do papel', () => {
  assert.deepEqual(nomes(buscarParadas(paradas, '537591300')), ['MARIA JOSÉ']);
  assert.deepEqual(nomes(buscarParadas(paradas, '291985')), ['JOANA PEREIRA']);
  assert.deepEqual(nomes(buscarParadas(paradas, '7')), ['MARIA DO']);
  assert.deepEqual(nomes(buscarParadas(paradas, '07')), ['MARIA DO']);
  assert.deepEqual(nomes(buscarParadas(paradas, 'e1')), ['JOANA PEREIRA']);
  // Pedaço do pedido também acha (o motorista lê os últimos dígitos da caixa).
  assert.deepEqual(nomes(buscarParadas(paradas, '1218')), ['MARIA DO']);
});

test('a última marcação sobrevive à página (o Android mata o app no WhatsApp)', () => {
  // localStorage de mentira: o Node não tem um.
  const guardado = new Map<string, string>();
  const g = globalThis as { localStorage?: unknown };
  const antes = g.localStorage;
  g.localStorage = {
    getItem: (k: string) => guardado.get(k) ?? null,
    setItem: (k: string, v: string) => void guardado.set(k, v),
  };
  try {
    assert.equal(lerUltimaMarcacao(), null);
    const m = { clienteId: 'c1', nome: 'MARIA', ponto: { lat: -9.41, lng: -36.63 }, emMs: 1000 };
    gravarUltimaMarcacao(m);
    assert.deepEqual(lerUltimaMarcacao(), m);
    // Lixo no armazenamento não vira marcação.
    guardado.set('local:ultimaMarcacao', '{"clienteId":"c1"}');
    assert.equal(lerUltimaMarcacao(), null);
    guardado.set('local:ultimaMarcacao', 'não é json');
    assert.equal(lerUltimaMarcacao(), null);
  } finally {
    g.localStorage = antes;
  }
  // Sem armazenamento nenhum: não estoura.
  assert.equal(lerUltimaMarcacao(), null);
});

test('entre a do aparelho e a da memória, vale a mais nova', () => {
  const a = { clienteId: 'a', nome: 'A', ponto: { lat: 0, lng: 0 }, emMs: 10 };
  const b = { ...a, clienteId: 'b', emMs: 20 };
  assert.equal(maisRecente(a, b), b);
  assert.equal(maisRecente(b, a), b);
  assert.equal(maisRecente(null, a), a);
  assert.equal(maisRecente(a, null), a);
  assert.equal(maisRecente(null, null), null);
});

test('a rota escolhida à mão volta depois do WhatsApp — no mesmo dia', () => {
  const guardado = new Map<string, string>();
  const g = globalThis as { localStorage?: unknown };
  const antes = g.localStorage;
  g.localStorage = {
    getItem: (k: string) => guardado.get(k) ?? null,
    setItem: (k: string, v: string) => void guardado.set(k, v),
  };
  try {
    assert.deepEqual(lerRotaEscolhida('2026-11-17'), { id: null, aba: 'abertas' });
    gravarRotaEscolhida('2026-11-17_aaaa0001', 'abertas', '2026-11-17');
    assert.deepEqual(lerRotaEscolhida('2026-11-17'), { id: '2026-11-17_aaaa0001', aba: 'abertas' });
    // No dia seguinte, abre na rota do dia — não na de ontem, concluída.
    gravarRotaEscolhida('2026-11-17_aaaa0001', 'fechadas', '2026-11-17');
    assert.deepEqual(lerRotaEscolhida('2026-11-18'), { id: null, aba: 'abertas' });
    guardado.set('rota:escolhida', 'lixo');
    assert.deepEqual(lerRotaEscolhida('2026-11-17'), { id: null, aba: 'abertas' });
  } finally {
    g.localStorage = antes;
  }
});
