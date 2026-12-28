import { test } from 'node:test';
import assert from 'node:assert/strict';
import { motoristaDaRota, motoristasParaRota } from './motoristas.js';

test('a rota só vai para MOTORISTA ativo — nem o Admin, nem o desativado', () => {
  const usuarios = [
    { id: 'a', nome: 'Logística VD Penedo', papel: 'admin' as const, ativo: true },
    { id: 'm', nome: 'Motorista Penedo', papel: 'motorista' as const, ativo: true },
    { id: 'x', nome: 'Motorista Antigo', papel: 'motorista' as const, ativo: false },
    { id: 'o', nome: 'Operador', papel: 'operador' as const, ativo: true },
  ];
  assert.deepEqual(motoristasParaRota(usuarios).map((u) => u.id), ['m']);
});

test('um motorista no CD da rota: é ele, sem escolher — e nunca o do outro CD', () => {
  const m = (id: string, cdId?: string) => ({ id, papel: 'motorista' as const, ativo: true, cdId });
  const usuarios = [m('mp', 'penedo'), m('ml', 'palmeira')];
  const dePalmeira = motoristasParaRota(usuarios, 'palmeira');
  assert.equal(motoristaDaRota(dePalmeira, ''), 'ml');
  // A escolha feita para a rota anterior, de Penedo, não passa para esta.
  assert.equal(motoristaDaRota(dePalmeira, 'mp'), 'ml');
  // Sem CD marcado aparece nos dois; com mais de um, ninguém vem escolhido.
  const comNovo = motoristasParaRota([...usuarios, m('novo')], 'palmeira');
  assert.deepEqual(comNovo.map((u) => u.id), ['ml', 'novo']);
  assert.equal(motoristaDaRota(comNovo, ''), '');
  assert.equal(motoristaDaRota(comNovo, 'mp'), '');
  assert.equal(motoristaDaRota(comNovo, 'novo'), 'novo');
  assert.equal(motoristaDaRota([], 'mp'), '');
});
