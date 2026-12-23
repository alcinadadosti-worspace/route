import { test } from 'node:test';
import assert from 'node:assert/strict';
import { textoDeQuemRecebeu } from './quemRecebeu.js';

test('quem recebeu: botão vira o mesmo texto que se digitava', () => {
  assert.equal(textoDeQuemRecebeu('cliente', 'MARIA DAS DORES SILVA', ''), 'Maria das Dores Silva');
  assert.equal(textoDeQuemRecebeu('familiar', 'X', ''), 'Familiar');
  assert.equal(textoDeQuemRecebeu('vizinho', 'X', ''), 'Vizinho(a)');
  assert.equal(textoDeQuemRecebeu('outro', 'X', '  filho  '), 'filho');
});

test('sem escolha, ou "outra pessoa" em branco, é não dizer', () => {
  assert.equal(textoDeQuemRecebeu(null, 'MARIA', ''), null);
  assert.equal(textoDeQuemRecebeu('outro', 'MARIA', '   '), null);
  assert.equal(textoDeQuemRecebeu('cliente', '   ', ''), null);
});

test('nunca passa do limite das rules (120)', () => {
  assert.ok((textoDeQuemRecebeu('outro', 'X', 'a'.repeat(300)) ?? '').length <= 100);
  assert.ok((textoDeQuemRecebeu('cliente', 'A '.repeat(200), '') ?? '').length <= 100);
});
