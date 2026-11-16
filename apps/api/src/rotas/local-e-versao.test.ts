import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Cliente, Pedido, Rota } from '@rota/shared';
import { criarClienteOsrm } from './osrm.js';
import { publicarRota } from './publicar.js';
import { darBaixa } from './baixa.js';
import { reconciliarComEntregas } from './reconciliar.js';
import { trocarObservacaoDaRota } from './observacao.js';
import { comVersaoDoPainel } from './versao-painel.js';
import { dispensarEnderecoDesatualizado } from '../importacao/endereco-desatualizado.js';
import { refazerPontoDoCliente } from '../importacao/servico.js';
import { RepositorioMemoria } from '../db/repositorio.js';
import { criarApp } from '../app.js';

const ROUTE = {
  code: 'Ok',
  routes: [
    {
      geometry: 'xyz',
      distance: 20000,
      duration: 1800,
      legs: [
        { distance: 10000, duration: 900 },
        { distance: 10000, duration: 900 },
        { distance: 10000, duration: 900 },
      ],
    },
  ],
};
const osrm = criarClienteOsrm('http://osrm.local', (async () => ({
  ok: true,
  status: 200,
  json: async () => ROUTE,
})) as unknown as typeof fetch)!;

function cliente(nome: string, coordenada: Cliente['coordenada']): Cliente {
  return {
    nome,
    documentoMascarado: '***',
    telefone: '+5582999990000',
    email: null,
    enderecoFiscal: { logradouro: 'RUA A', numero: '1', bairro: 'CENTRO', municipio: 'IGACI', uf: 'AL', cep: '' },
    coordenada,
    statusMapeamento: coordenada ? 'geocodificado' : 'nao_mapeado',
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
    numeroPedido: String(numeroNota),
    lote: null,
    clienteId,
    emitidoEm: '2026-11-16T08:00:00-03:00',
    itens: [],
    valorTotal: 100,
    volumes: 1,
    pesoBrutoKg: 2,
    status,
    rotaId: null,
    xmlStoragePath: null,
    cdId: 'palmeira',
    ...extra,
  };
}

async function cenario() {
  const repo = new RepositorioMemoria();
  await repo.salvarCliente('c1', cliente('MARIA', { lat: -9.5, lng: -36.6 }));
  await repo.salvarCliente('c2', cliente('JOANA', { lat: -9.51, lng: -36.61 }));
  await repo.salvarCliente('c3', cliente('SITIO DA ANA', null));
  await repo.salvarPedido('p1', pedido('c1', 101, 'pronto_para_rota'));
  // Entrega no trabalho da Joana: ponto escolhido pelo escritório (8.4).
  await repo.salvarPedido(
    'p2',
    pedido('c2', 102, 'pronto_para_rota', {
      usarEnderecoEntrega: true,
      coordenadaEntrega: { lat: -9.6, lng: -36.7 },
    }),
  );
  await repo.salvarPedido('r1', pedido('c3', 201, 'pendente_de_mapeamento'));
  return repo;
}

const ENTRADA = { cdId: 'palmeira', motoristaId: 'motorista-demo' };

test('publicação: rota nasce com versaoPainel 0 e marca a entrega em outro local', async () => {
  const repo = await cenario();
  const r = await publicarRota({ ...ENTRADA, pedidoIds: ['p1', 'p2'], excecaoIds: ['r1'] }, repo, osrm);
  assert.ok(r.ok, JSON.stringify(r));
  if (!r.ok) return;
  assert.equal(r.rota.versaoPainel, 0);
  const porPedido = new Map(r.rota.paradas.map((p) => [p.pedidoId, p]));
  assert.equal(porPedido.get('p2')!.entregaEmOutroLocal, true);
  // Parada comum continua com a forma de sempre.
  assert.equal('entregaEmOutroLocal' in porPedido.get('p1')!, false);
});

test('baixa no painel avança a versão; trocar a observação do PDF não', async () => {
  const repo = await cenario();
  const r = await publicarRota({ ...ENTRADA, pedidoIds: ['p1', 'p2'] }, repo, osrm);
  assert.ok(r.ok);
  if (!r.ok) return;
  const obs = await trocarObservacaoDaRota(repo, r.rotaId, { observacao: 'chave na portaria' });
  assert.ok(obs.ok, JSON.stringify(obs));
  assert.equal((await repo.obterRota(r.rotaId))!.versaoPainel, 0);

  const b = await darBaixa(repo, r.rotaId, [{ pedidoId: 'p1', resultado: 'entregue' }], 'admin');
  assert.ok(b.ok, JSON.stringify(b));
  assert.equal((await repo.obterRota(r.rotaId))!.versaoPainel, 1);
});

test('rota antiga sem o campo: a primeira escrita do servidor cria a versão 1', () => {
  const antes = { paradas: [{ status: 'em_rota' }], status: 'publicada', concluidaEm: null } as unknown as Rota;
  const depois = { ...antes, paradas: [{ status: 'entregue' }] } as unknown as Rota;
  assert.equal(comVersaoDoPainel(antes, depois).versaoPainel, 1);
  assert.equal(comVersaoDoPainel(antes, { ...antes }).versaoPainel, undefined);
  // Exceção mudou: conta.
  const comExc = { ...antes, excecoes: [{ status: 'em_rota' }] } as unknown as Rota;
  assert.equal(
    comVersaoDoPainel({ ...comExc, versaoPainel: 4 }, { ...comExc, excecoes: [{ status: 'entregue' }] } as unknown as Rota)
      .versaoPainel,
    5,
  );
});

test('reconciliação devolve à rota a EXCEÇÃO confirmada pelo app', async () => {
  const repo = await cenario();
  const r = await publicarRota({ ...ENTRADA, pedidoIds: ['p1'], excecaoIds: ['r1'] }, repo, osrm);
  assert.ok(r.ok);
  if (!r.ok) return;
  // O lote do app foi recusado (rules antigas não deixam escrever `excecoes`);
  // o registro de entrega, que vai à parte, foi aceito.
  repo.entregas.push({
    pedidoId: 'r1',
    rotaId: r.rotaId,
    clienteId: 'c3',
    resultado: 'entregue',
    confirmadaEm: '2026-11-16T10:00:00Z',
    posicaoConfirmacao: { lat: -9.55, lng: -36.65 },
    gravadaPor: 'motorista-demo',
    recebidoPor: 'ANA',
  });
  assert.deepEqual(await reconciliarComEntregas(repo, r.rotaId), { ok: true, aplicadas: 1 });
  const rota = (await repo.obterRota(r.rotaId))!;
  assert.equal(rota.excecoes![0]!.status, 'entregue');
  assert.equal(rota.excecoes![0]!.recebidoPor, 'ANA');
  assert.equal(rota.paradas[0]!.status, 'em_rota');
  assert.equal(rota.status, 'em_execucao');
  assert.equal((await repo.obterPedido('r1'))!.status, 'entregue');
  // A escrita do servidor avançou a versão: a escrita velha do app agora é recusada.
  assert.equal(rota.versaoPainel, 1);
});

test('dispensar endereço desatualizado tira só a comparação, não o local confirmado', async () => {
  const repo = await cenario();
  const local = { lat: -9.52, lng: -36.62 };
  await repo.atualizarCliente('c1', {
    coordenada: local,
    statusMapeamento: 'mapeado',
    mapeadoPor: 'motorista-demo',
    mapeadoEm: '2026-11-16T10:00:00Z',
    pontoDoEndereco: { lat: -9.5, lng: -36.6 },
  });
  assert.deepEqual(await dispensarEnderecoDesatualizado(repo, 'c1'), { ok: true });
  const c = (await repo.obterCliente('c1'))!;
  assert.equal(c.pontoDoEndereco, null);
  assert.deepEqual(c.coordenada, local);
  assert.equal(c.statusMapeamento, 'mapeado');
  assert.deepEqual(await dispensarEnderecoDesatualizado(repo, 'nao-existe'), {
    ok: false,
    status: 404,
    erro: 'Cliente não encontrado',
  });
});

test('refazer ponto descarta também a comparação com o endereço', async () => {
  const repo = await cenario();
  await repo.atualizarCliente('c1', {
    coordenada: { lat: -9.52, lng: -36.62 },
    statusMapeamento: 'mapeado',
    pontoDoEndereco: { lat: -9.5, lng: -36.6 },
  });
  await refazerPontoDoCliente(repo, 'c1', null);
  assert.equal((await repo.obterCliente('c1'))!.pontoDoEndereco, null);
});

test('acompanhamento confere também rota FECHADA com parada presa em "em rota"', async () => {
  // O motorista fechou sem sinal; as confirmações da fila foram recusadas (o
  // escritório mexeu na rota no meio) e o fechamento passou. O registro de
  // entrega está lá — só faltava alguém conferir rota fechada.
  const repo = await cenario();
  const r = await publicarRota({ ...ENTRADA, pedidoIds: ['p1'], excecaoIds: ['r1'] }, repo, osrm);
  assert.ok(r.ok);
  if (!r.ok) return;
  const rota = (await repo.obterRota(r.rotaId))!;
  await repo.salvarRota(r.rotaId, { ...rota, status: 'concluida', concluidaEm: new Date().toISOString() });
  repo.entregas.push({
    pedidoId: 'r1', rotaId: r.rotaId, clienteId: 'c3', resultado: 'entregue',
    confirmadaEm: new Date().toISOString(), posicaoConfirmacao: null, gravadaPor: 'motorista-demo',
  });
  const app = await criarApp({ repo });
  const resp = await app.inject({ method: 'GET', url: '/api/acompanhamento' });
  assert.equal(resp.statusCode, 200);
  const depois = (await repo.obterRota(r.rotaId))!;
  assert.equal(depois.excecoes![0]!.status, 'entregue');
  assert.equal((await repo.obterPedido('r1'))!.status, 'entregue');
  assert.equal(depois.status, 'concluida');
  await app.close();
});
