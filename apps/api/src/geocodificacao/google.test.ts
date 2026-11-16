import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EnderecoFiscal } from '@rota/shared';
import { criarGeocodificadorGoogle } from './google.js';

/**
 * O que a Geocoding API responde e o que isso vira. A distinção que importa:
 * "não existe no mapa" (definitivo — guarda-se para não pagar de novo) contra
 * "a Google não respondeu agora" (passageiro — tenta-se depois). Antes as duas
 * eram `null`, e um timeout virava a marca permanente de endereço inexistente.
 */

const ENDERECO: EnderecoFiscal = {
  logradouro: 'RUA INVENTADA',
  numero: '10',
  bairro: 'CENTRO',
  municipio: 'PENEDO',
  uf: 'AL',
  cep: '57200000',
};

async function comResposta<T>(corpo: unknown, status: number, fn: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(corpo), { status, headers: { 'content-type': 'application/json' } })) as typeof fetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
}

const geo = () => criarGeocodificadorGoogle('chave-de-teste')!;

test('ZERO_RESULTS é "sem resultado" definitivo: null, sem exceção', async () => {
  const r = await comResposta({ status: 'ZERO_RESULTS', results: [] }, 200, () => geo().geocodificar(ENDERECO));
  assert.equal(r, null);
});

for (const status of ['OVER_QUERY_LIMIT', 'OVER_DAILY_LIMIT', 'REQUEST_DENIED']) {
  test(`${status} é falha passageira que PARA o lote (não é "sem resultado")`, async () => {
    await comResposta({ status, results: [] }, 200, () =>
      assert.rejects(geo().geocodificar(ENDERECO), (e: unknown) => (e as { pararLote?: boolean }).pararLote === true),
    );
  });
}

test('UNKNOWN_ERROR é falha passageira que NÃO para o lote', async () => {
  await comResposta({ status: 'UNKNOWN_ERROR', results: [] }, 200, () =>
    assert.rejects(geo().geocodificar(ENDERECO), (e: unknown) => (e as { pararLote?: boolean }).pararLote === false),
  );
});

test('HTTP 5xx é falha passageira, não "sem resultado"', async () => {
  await comResposta({}, 503, () =>
    assert.rejects(geo().geocodificar(ENDERECO), (e: unknown) => (e as { pararLote?: boolean }).pararLote === false),
  );
});

test('resultado OK continua vindo com a precisão e o município conferidos', async () => {
  const r = await comResposta(
    {
      status: 'OK',
      results: [
        {
          geometry: { location: { lat: -10.28, lng: -36.58 }, location_type: 'ROOFTOP' },
          address_components: [{ long_name: 'Penedo', types: ['administrative_area_level_2'] }],
        },
      ],
    },
    200,
    () => geo().geocodificar(ENDERECO),
  );
  assert.deepEqual(r, { coordenada: { lat: -10.28, lng: -36.58 }, precisa: true, municipioConfere: true });
});
