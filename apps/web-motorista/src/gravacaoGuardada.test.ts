import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apagarGravacao, guardarGravacao, IDADE_MAXIMA_GRAVACAO_MS, lerGravacao } from './gravacaoGuardada.js';
import { GravadorTrilha } from './gravadorTrilha.js';

test('a gravação do caminho sobrevive à página (o WhatsApp do aviso mata o app)', () => {
  const guardado = new Map<string, string>();
  const g = globalThis as { localStorage?: unknown };
  const antes = g.localStorage;
  g.localStorage = {
    getItem: (k: string) => guardado.get(k) ?? null,
    setItem: (k: string, v: string) => void guardado.set(k, v),
    removeItem: (k: string) => void guardado.delete(k),
  };
  try {
    const gravador = new GravadorTrilha();
    const ponto = (i: number) => ({ lat: -9.43 + i * 0.001, lng: -36.62, precisaoM: 5, t: 1000 + i });
    for (let i = 0; i < 11; i++) gravador.registrar(ponto(i) as never);
    assert.equal(gravador.quantidade, 11);
    guardarGravacao('r1', 'p1', gravador.estado, 10_000);

    // A página morreu; a tela da MESMA parada retoma de onde parou.
    const retomado = new GravadorTrilha(undefined, lerGravacao('r1', 'p1', 20_000));
    assert.equal(retomado.quantidade, 11);
    assert.equal(retomado.iniciadaEm, gravador.iniciadaEm);
    assert.equal(lerGravacao('r1', 'p2', 20_000), null, 'outra parada não herda');
    // Velha demais (a página de ontem) não emenda no caminho de hoje.
    assert.equal(lerGravacao('r1', 'p1', 10_000 + IDADE_MAXIMA_GRAVACAO_MS + 1), null);
    // Encerrada (salva ou descartada), some.
    apagarGravacao('r1', 'p1');
    assert.equal(lerGravacao('r1', 'p1', 20_000), null);
    guardado.set('trilha:gravando:r1:p1', 'lixo');
    assert.equal(lerGravacao('r1', 'p1', 20_000), null);
  } finally {
    g.localStorage = antes;
  }
});
