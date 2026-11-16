import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  comPrazo,
  fecharSeForDaParada,
  IDADE_MAXIMA_LEITURA_MS,
  montarEntrega,
  posicaoParaRegistro,
} from './registroEntrega.js';

const base = {
  entregaId: 'e123',
  pedidoId: 'p1',
  rotaId: 'r1',
  clienteId: 'c1',
  resultado: 'ausente' as const,
  confirmadaEm: '2026-10-29T10:00:00.000Z',
  posicao: { lat: -9.5, lng: -36.4 },
  uid: 'm1',
  recebidoPor: null,
};

test('foto que não foi guardada no aparelho não vira caminho no registro imutável', () => {
  assert.equal(montarEntrega({ ...base, fotoGuardada: false }).comprovantePath, null);
  assert.equal(
    montarEntrega({ ...base, fotoGuardada: true }).comprovantePath,
    'entregas/e123/comprovante.jpg',
  );
});

test('registro tem exatamente as chaves que as rules aceitam', () => {
  // `firestore.rules` usa keys().hasOnly([...]): chave a mais recusa o registro.
  assert.deepEqual(Object.keys(montarEntrega({ ...base, fotoGuardada: false })).sort(), [
    'clienteId',
    'comprovantePath',
    'confirmadaEm',
    'gravadaPor',
    'pedidoId',
    'posicaoConfirmacao',
    'recebidoPor',
    'resultado',
    'rotaId',
  ]);
});

test('nome de quem recebeu: espaços viram "sem nome", não string vazia', () => {
  assert.equal(montarEntrega({ ...base, recebidoPor: '   ', fotoGuardada: false }).recebidoPor, null);
  assert.equal(montarEntrega({ ...base, recebidoPor: ' Ana ', fotoGuardada: false }).recebidoPor, 'Ana');
});

test('posição do registro sai da leitura que a tela já tem — se recente e de satélite', () => {
  const agora = 5_000_000;
  const boa = { lat: -9.5, lng: -36.4, precisaoM: 12, t: agora - 2000 };
  assert.deepEqual(posicaoParaRegistro(boa, agora), { lat: -9.5, lng: -36.4 });
  assert.equal(posicaoParaRegistro({ ...boa, precisaoM: 1500 }, agora), null, 'leitura de rede não é prova');
  assert.equal(
    posicaoParaRegistro({ ...boa, t: agora - IDADE_MAXIMA_LEITURA_MS - 1 }, agora),
    null,
    'leitura velha não é "aqui"',
  );
  assert.equal(posicaoParaRegistro({ ...boa, precisaoM: Number.NaN }, agora), null);
  assert.equal(posicaoParaRegistro(null, agora), null);
});

test('prazo: cumpre a tempo dá true; recusa ou estouro dão false — nunca fica pendurado', async () => {
  assert.equal(await comPrazo(Promise.resolve(), 50), true);
  assert.equal(await comPrazo(Promise.reject(new Error('quota')), 50), false);
  assert.equal(await comPrazo(new Promise(() => {}), 20), false);
});

test('confirmar A fecha o comprovante de A — e NÃO o de B, aberto e preenchido no meio tempo', () => {
  const doA = { pedidoId: 'A', resultado: 'entregue' as const };
  const doB = { pedidoId: 'B', resultado: 'entregue' as const };
  assert.equal(fecharSeForDaParada<typeof doA>('A')(doA), null);
  assert.equal(fecharSeForDaParada<typeof doB>('A')(doB), doB, 'o comprovante de B continua aberto');
  // Os motivos de insucesso guardam só o pedidoId.
  assert.equal(fecharSeForDaParada<string>('A')('A'), null);
  assert.equal(fecharSeForDaParada<string>('A')('B'), 'B');
  assert.equal(fecharSeForDaParada<string>('A')(null), null);
});
