import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  apagarFachadaPendente,
  gravarFachadaPendente,
  IDADE_MAXIMA_PENDENTE_MS,
  lerFachadaPendente,
  textoDaRetomada,
} from './fachadaPendente.js';

const pedido = { uid: 'u1', clienteId: 'c1', nome: 'Maria', fase: 'camera' as const };

function comArmazenamento(corpo: (guardado: Map<string, string>) => void) {
  const guardado = new Map<string, string>();
  const g = globalThis as { localStorage?: unknown };
  const antes = g.localStorage;
  g.localStorage = {
    getItem: (k: string) => guardado.get(k) ?? null,
    setItem: (k: string, v: string) => void guardado.set(k, v),
    removeItem: (k: string) => void guardado.delete(k),
  };
  try {
    corpo(guardado);
  } finally {
    g.localStorage = antes;
  }
}

test('o pedido da fachada sobrevive ao app morto pela câmera, e vence', () => {
  comArmazenamento(() => {
    gravarFachadaPendente(pedido, 1000);
    assert.deepEqual(lerFachadaPendente(2000), { ...pedido, emMs: 1000 });
    assert.equal(lerFachadaPendente(1000 + IDADE_MAXIMA_PENDENTE_MS + 1), null);
  });
});

test('a foto da cliente anterior não apaga o pedido da próxima', () => {
  comArmazenamento(() => {
    gravarFachadaPendente({ ...pedido, clienteId: 'c2' });
    apagarFachadaPendente('c1');
    assert.equal(lerFachadaPendente()?.clienteId, 'c2');
    apagarFachadaPendente('c2');
    assert.equal(lerFachadaPendente(), null);
  });
});

test('armazenamento estragado ou ausente é como não haver pedido', () => {
  comArmazenamento((guardado) => {
    guardado.set('foto:fachadaPendente', 'não é json');
    assert.equal(lerFachadaPendente(), null);
    guardado.set('foto:fachadaPendente', '{"clienteId":"c1"}');
    assert.equal(lerFachadaPendente(), null);
  });
  assert.equal(lerFachadaPendente(), null);
  gravarFachadaPendente(pedido);
  apagarFachadaPendente();
});

test('na volta, diz onde o app morreu — e nada quando a câmera nem abriu', () => {
  assert.match(textoDaRetomada('camera')!, /galeria/);
  assert.match(textoDaRetomada('guardando')!, /memória/);
  assert.equal(textoDaRetomada('pedir'), null);
});
