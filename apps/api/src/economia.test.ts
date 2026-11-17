import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Cliente, Pedido } from '@rota/shared';
import { criarApp } from './app.js';
import { RepositorioMemoria } from './db/repositorio.js';

/**
 * Economia de leituras do Firestore (17/11/2026): o painel lia as coleções
 * inteiras em toda aba. Medido em produção: 1.171 clientes e 591 pedidos, 554
 * deles já ENTREGUES — o histórico, que cresce ~40 por dia.
 */

function cliente(nome: string): Cliente {
  return {
    nome,
    documentoMascarado: '***',
    telefone: null,
    email: null,
    enderecoFiscal: { logradouro: 'RUA A', numero: '1', bairro: 'CENTRO', municipio: 'IGACI', uf: 'AL', cep: '' },
    coordenada: { lat: -9.5, lng: -36.6 },
    statusMapeamento: 'geocodificado',
    trilhaAtivaId: null,
    mapeadoPor: null,
    mapeadoEm: null,
    fotoReferenciaPath: null,
    observacoes: '',
  };
}

function pedido(clienteId: string, numeroNota: number, status: Pedido['status'], extra: Partial<Pedido> = {}): Pedido {
  return {
    numeroNota,
    serie: 1,
    numeroPedido: String(530000000 + numeroNota),
    lote: null,
    clienteId,
    emitidoEm: `2026-11-${String(numeroNota % 28 + 1).padStart(2, '0')}T08:00:00-03:00`,
    itens: [],
    valorTotal: 100,
    volumes: 1,
    pesoBrutoKg: 1,
    status,
    rotaId: null,
    xmlStoragePath: null,
    cdId: 'palmeira',
    ...extra,
  };
}

async function cenario() {
  const repo = new RepositorioMemoria();
  await repo.salvarCliente('c1', cliente('MARIA'));
  await repo.salvarCliente('c2', cliente('ANA'));
  await repo.salvarCliente('c3', cliente('JOANA'));
  await repo.salvarPedido('p1', pedido('c1', 1, 'entregue', { romaneio: '1723241' }));
  await repo.salvarPedido('p2', pedido('c2', 2, 'pronto_para_rota'));
  await repo.salvarPedido('p3', pedido('c3', 3, 'pendente_de_decisao'));
  await repo.salvarPedido('p4', pedido('c1', 4, 'retirada'));
  return { repo, app: await criarApp({ repo }) };
}

test('/api/pedidos?escopo=ativos deixa de fora só o ENTREGUE, mais novo primeiro', async () => {
  const { app } = await cenario();
  const ativos = (await app.inject({ method: 'GET', url: '/api/pedidos?escopo=ativos' })).json() as Array<{ id: string }>;
  assert.deepEqual(ativos.map((p) => p.id), ['p4', 'p3', 'p2']);
  // Sem escopo, tudo — as abas do histórico continuam iguais.
  const todos = (await app.inject({ method: 'GET', url: '/api/pedidos' })).json() as unknown[];
  assert.equal(todos.length, 4);
  await app.close();
});

test('/api/pedidos/busca acha o ENTREGUE pelo nº do pedido, da nota ou do romaneio', async () => {
  const { app } = await cenario();
  const ids = async (termo: string) =>
    ((await app.inject({ method: 'GET', url: `/api/pedidos/busca?termo=${termo}` })).json() as Array<{ id: string }>).map(
      (p) => p.id,
    );
  assert.deepEqual(await ids('530000001'), ['p1']);
  assert.deepEqual(await ids('1'), ['p1'], 'nº da nota');
  assert.deepEqual(await ids('1723241'), ['p1'], 'romaneio');
  assert.deepEqual(await ids('p1'), ['p1'], 'id');
  assert.deepEqual(await ids('999'), []);
  // Barra viraria caminho de documento; vazio, consulta sem sentido.
  for (const ruim of ['a%2Fb', '', 'x'.repeat(65)]) {
    assert.equal((await app.inject({ method: 'GET', url: `/api/pedidos/busca?termo=${ruim}` })).statusCode, 400);
  }
  await app.close();
});

test('/api/decisoes traz só o que espera decisão e os clientes DISSO', async () => {
  const { app } = await cenario();
  const r = (await app.inject({ method: 'GET', url: '/api/decisoes' })).json() as {
    pedidos: Array<{ id: string }>;
    clientes: Array<{ id: string }>;
  };
  assert.deepEqual(r.pedidos.map((p) => p.id), ['p3']);
  assert.deepEqual(r.clientes.map((c) => c.id), ['c3']);
  await app.close();
});
