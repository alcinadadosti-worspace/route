import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ANDAMENTO_INICIAL, resumoDaLocalizacao, somarLote, type RespostaDoLote } from './localizacao.js';

const lote = (r: Partial<RespostaDoLote>): RespostaDoLote => ({
  restantes: 0,
  processados: 0,
  geocodificados: 0,
  aproximados: 0,
  semResultado: 0,
  falhas: 0,
  ...r,
});

test('o cursor salta os sem resultado E as falhas: senão metade das falhas nunca era tentada', () => {
  const um = somarLote(ANDAMENTO_INICIAL, lote({ restantes: 90, processados: 7, geocodificados: 4, semResultado: 3, falhas: 3 }));
  assert.equal(um.andamento.pular, 6);
  assert.equal(um.continuar, true);
  const dois = somarLote(um.andamento, lote({ restantes: 0, processados: 10, geocodificados: 10 }));
  assert.equal(dois.continuar, false);
  assert.deepEqual(
    { feitos: dois.andamento.feitos, semResultado: dois.andamento.semResultado, falhas: dois.andamento.falhas },
    { feitos: 14, semResultado: 3, falhas: 3 },
  );
});

test('API anterior sem `falhas`: conta zero, como antes', () => {
  const r = somarLote(ANDAMENTO_INICIAL, { restantes: 5, processados: 10, geocodificados: 7, aproximados: 0, semResultado: 3 });
  assert.equal(r.andamento.pular, 3);
  assert.equal(r.andamento.falhas, 0);
});

test('Google recusando: para e diz ERRO, não "concluída"', () => {
  const r = somarLote(
    ANDAMENTO_INICIAL,
    lote({ restantes: 240, processados: 0, falhas: 10, falha: { motivo: 'A Google não respondeu a busca de endereço (REQUEST_DENIED)', parouLote: true } }),
  );
  assert.equal(r.continuar, false);
  const resumo = resumoDaLocalizacao(r.andamento);
  assert.equal(resumo.tipo, 'erro');
  assert.match(resumo.texto, /REQUEST_DENIED/);
  assert.doesNotMatch(resumo.texto, /concluída/);
});

test('nada resolvido num lote também para (Google fora do ar), e o fim pede para clicar de novo', () => {
  const r = somarLote(ANDAMENTO_INICIAL, lote({ restantes: 50, processados: 0, falhas: 10, falha: { motivo: 'sem resposta', parouLote: false } }));
  assert.equal(r.continuar, false);
  const resumo = resumoDaLocalizacao(r.andamento);
  assert.equal(resumo.tipo, 'erro');
  assert.match(resumo.texto, /10 ficaram sem resposta da Google \(sem resposta\) — clique em Localizar de novo/);
});

test('sem falha nenhuma: sucesso, sem placeholder vazando', () => {
  const r = somarLote(ANDAMENTO_INICIAL, lote({ restantes: 0, processados: 5, geocodificados: 3, aproximados: 1, semResultado: 1 }));
  const resumo = resumoDaLocalizacao(r.andamento);
  assert.equal(resumo.tipo, 'sucesso');
  assert.equal(
    resumo.texto,
    'Localização concluída: 4 endereço(s) ganharam ponto · 1 a busca não achou (vão como exceção da cidade, ou se mapeiam em campo). Monte a rota na aba Rotas.',
  );
  assert.doesNotMatch(resumo.texto, /undefined|null|NaN/);
});
