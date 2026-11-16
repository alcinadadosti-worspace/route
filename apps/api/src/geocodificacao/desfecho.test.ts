import { test } from 'node:test';
import assert from 'node:assert/strict';
import { desfechoDaFalha, desfechoDoResultado } from './desfecho.js';
import { FalhaDeGeocodificacao } from './google.js';

const PONTO = { lat: -9.925, lng: -36.47 };

test('ponto preciso ou aproximado no município certo é ponto', () => {
  assert.deepEqual(desfechoDoResultado({ coordenada: PONTO, precisa: true, municipioConfere: true }, null), {
    tipo: 'ponto',
    coordenada: PONTO,
    precisa: true,
  });
  assert.deepEqual(desfechoDoResultado({ coordenada: PONTO, precisa: false, municipioConfere: true }, null), {
    tipo: 'ponto',
    coordenada: PONTO,
    precisa: false,
  });
});

test('nada achado ou fora do município é "sem resultado" definitivo', () => {
  assert.deepEqual(desfechoDoResultado(null, null), { tipo: 'sem-resultado' });
  assert.deepEqual(desfechoDoResultado({ coordenada: PONTO, precisa: false, municipioConfere: false }, null), {
    tipo: 'sem-resultado',
  });
});

test('o MESMO ponto que o Admin descartou é "sem resultado" — mesmo arredondado diferente', () => {
  const descartado = { lat: -9.9250001, lng: -36.4700002 };
  assert.deepEqual(desfechoDoResultado({ coordenada: PONTO, precisa: true, municipioConfere: true }, descartado), {
    tipo: 'sem-resultado',
  });
  // Outro ponto vale normalmente.
  assert.equal(
    desfechoDoResultado({ coordenada: { lat: -9.8, lng: -36.4 }, precisa: true, municipioConfere: true }, descartado).tipo,
    'ponto',
  );
});

test('exceção é falha passageira; só a recusa da Google (cota, chave) para o lote', () => {
  const timeout = desfechoDaFalha(new Error('timeout'));
  assert.equal(timeout.tipo === 'falha' && timeout.pararLote, false);
  const desconhecido = desfechoDaFalha(new FalhaDeGeocodificacao('UNKNOWN_ERROR', false));
  assert.equal(desconhecido.tipo === 'falha' && desconhecido.pararLote, false);
  const cota = desfechoDaFalha(new FalhaDeGeocodificacao('OVER_QUERY_LIMIT', true));
  assert.equal(cota.tipo === 'falha' && cota.pararLote, true);
});

test('o motivo da falha diz o status da Google; erro de outra origem vira texto fixo', () => {
  const cota = desfechoDaFalha(new FalhaDeGeocodificacao('REQUEST_DENIED', true));
  assert.match(cota.tipo === 'falha' ? cota.motivo : '', /REQUEST_DENIED/);
  // A mensagem crua (que pode trazer URL, chave, pilha) não vai para a tela.
  const cru = desfechoDaFalha(new Error('getaddrinfo ENOTFOUND maps.googleapis.com?key=SEGREDO'));
  assert.doesNotMatch(cru.tipo === 'falha' ? cru.motivo : 'SEGREDO', /SEGREDO/);
});
