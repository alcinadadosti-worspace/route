import { test } from 'node:test';
import assert from 'node:assert/strict';
import { enderecoEhMaisNovo } from './endereco-mais-novo.js';

test('sem data guardada, o endereço que chega vale', () => {
  assert.equal(enderecoEhMaisNovo('2026-03-10T09:00:00-03:00', null), true);
  assert.equal(enderecoEhMaisNovo('2026-03-10T09:00:00-03:00', undefined), true);
});

test('mais velho não substitui o mais novo; o mesmo instante substitui', () => {
  assert.equal(enderecoEhMaisNovo('2026-03-10T09:00:00-03:00', '2026-04-10T09:00:00-03:00'), false);
  assert.equal(enderecoEhMaisNovo('2026-04-10T09:00:00-03:00', '2026-03-10T09:00:00-03:00'), true);
  assert.equal(enderecoEhMaisNovo('2026-04-10T09:00:00-03:00', '2026-04-10T09:00:00-03:00'), true);
});

test('compara o INSTANTE, não o texto: fuso diferente não inverte a ordem', () => {
  // 08:00 em UTC é 05:00 em Maceió — anterior às 06:00 de Maceió.
  assert.equal(enderecoEhMaisNovo('2026-04-10T08:00:00Z', '2026-04-10T06:00:00-03:00'), false);
});

test('data que chega vazia ou ilegível não regride o endereço', () => {
  assert.equal(enderecoEhMaisNovo('', '2026-04-10T09:00:00-03:00'), false);
  assert.equal(enderecoEhMaisNovo('lixo', '2026-04-10T09:00:00-03:00'), false);
});
