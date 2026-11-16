import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ehAvisoDeCacheEmMemoria } from './cacheOffline.js';

test('reconhece o aviso do SDK de que a fila offline foi para a memória', () => {
  // Formato do `logWarn` do @firebase/firestore 4.16 (mensagem inventada no resto).
  assert.equal(
    ehAvisoDeCacheEmMemoria(
      'Firestore (12.16.0): Error using user provided cache. Falling back to memory cache: ' +
        'FirebaseError: [code=failed-precondition]: outra aba',
    ),
    true,
  );
});

test('outros avisos do Firebase não acendem a faixa', () => {
  assert.equal(ehAvisoDeCacheEmMemoria('Firestore (12.16.0): Could not reach Cloud Firestore backend.'), false);
  assert.equal(ehAvisoDeCacheEmMemoria(''), false);
  assert.equal(ehAvisoDeCacheEmMemoria(null), false);
});
