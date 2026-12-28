import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dimensoesDaFoto, textoDoErroDaCamera } from './camera.js';

test('a foto cabe no teto pelo lado maior, em pé ou deitada, e nunca amplia', () => {
  assert.deepEqual(dimensoesDaFoto(1920, 1080, 1280), { largura: 1280, altura: 720 });
  assert.deepEqual(dimensoesDaFoto(1080, 1920, 1280), { largura: 720, altura: 1280 });
  assert.deepEqual(dimensoesDaFoto(640, 480, 1280), { largura: 640, altura: 480 });
});

test('câmera que não abre diz o que fazer, com o código', () => {
  assert.match(textoDoErroDaCamera({ name: 'NotAllowedError' }), /permissão.*\(NotAllowedError\)/);
  assert.match(textoDoErroDaCamera({ name: 'NotReadableError' }), /Outro aplicativo/);
  assert.match(textoDoErroDaCamera(undefined), /\(desconhecido\)/);
});
