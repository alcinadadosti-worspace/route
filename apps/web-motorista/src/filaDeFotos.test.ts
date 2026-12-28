import { test } from 'node:test';
import assert from 'node:assert/strict';
import { textoDaFila, textoDoErroAoGuardar, textoDoErroDeEnvio } from './filaDeFotos.js';

const vazia = { fachadas: [], comprovantes: 0, enviando: false, erroFachada: null, erroComprovante: null };

test('a fila soma fachadas e comprovantes, e some quando não há nada', () => {
  assert.equal(textoDaFila(vazia), null);
  assert.equal(textoDaFila({ ...vazia, fachadas: ['c1'] }), '1 foto esperando envio');
  assert.equal(textoDaFila({ ...vazia, fachadas: ['c1'], comprovantes: 2 }), '3 fotos esperando envio');
});

test('o erro mostrado leva o código real, conhecido ou não', () => {
  assert.match(textoDoErroDeEnvio({ code: 'storage/unauthorized' }), /recusou.*\(storage\/unauthorized\)/);
  assert.match(textoDoErroDeEnvio({ code: 'storage/novidade' }), /\(storage\/novidade\)/);
  assert.match(textoDoErroDeEnvio(undefined), /\(desconhecido\)/);
  assert.match(textoDoErroAoGuardar({ name: 'QuotaExceededError', code: 22 }), /sem espaço.*\(QuotaExceededError\)/);
});
