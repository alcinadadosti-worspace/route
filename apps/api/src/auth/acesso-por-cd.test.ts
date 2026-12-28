import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Cliente, ParadaRota, Pedido, Rota } from '@rota/shared';
import { criarApp } from '../app.js';
import { RepositorioMemoria } from '../db/repositorio.js';
import type { ClienteOsrm } from '../rotas/osrm.js';
import { cdDoClaim, claimsDaConta } from './acesso.js';
import type { Autenticador } from './autenticador.js';

/**
 * A divisão do escritório por CD, vista de fora: pelos endpoints, com a conta
 * de cada CD. O que se prova é que NADA de um CD chega ao outro — por isso cada
 * lado tem uma marca nos nomes, e o teste procura a marca no corpo inteiro da
 * resposta, e não campo por campo.
 */
const MARCA = { penedo: 'PENEDENSE', palmeira: 'PALMEIRINA' } as const;
type Cd = keyof typeof MARCA;
/** Prefixo dos ids de cada lado: clientes 1001…/2001…, pedidos 510…/520…. */
const N = { penedo: '1', palmeira: '2' } as const;
const ROTA = { penedo: '2026-12-28_aaaa1111', palmeira: '2026-12-28_bbbb2222' } as const;

const autenticador: Autenticador = {
  async verificar(token) {
    if (token === 'geral') return { uid: 'u-geral', papel: 'admin', cd: null };
    if (token === 'penedo' || token === 'palmeira') return { uid: `u-${token}`, papel: 'admin', cd: token };
    if (token === 'op-penedo') return { uid: 'u-op', papel: 'operador', cd: 'penedo' };
    if (token === 'cd-que-nao-existe') return { uid: 'u-x', papel: 'admin', cd: 'maceio' };
    // Claim de CD num motorista não muda nada: ele alcança as rotas dele.
    if (token === 'motorista-palmeira') return { uid: 'mot-palmeira', papel: 'motorista', cd: 'penedo' };
    return null;
  },
};

function cliente(cd: Cd, extra: Partial<Cliente> = {}): Cliente {
  return {
    nome: `${MARCA[cd]} DA SILVA`,
    documentoMascarado: '***',
    telefone: null,
    email: null,
    enderecoFiscal: { logradouro: `RUA ${MARCA[cd]}`, numero: '1', bairro: 'CENTRO', municipio: 'PENEDO', uf: 'AL', cep: '57200000' },
    coordenada: { lat: -10.28, lng: -36.56 },
    statusMapeamento: 'geocodificado',
    trilhaAtivaId: null,
    mapeadoPor: null,
    mapeadoEm: null,
    fotoReferenciaPath: null,
    observacoes: '',
    ...extra,
  };
}

function pedido(cd: Cd | null, clienteId: string, status: Pedido['status'], extra: Partial<Pedido> = {}): Pedido {
  return {
    numeroNota: 777,
    serie: 1,
    numeroPedido: null,
    lote: cd ? MARCA[cd] : 'SEM-CD',
    clienteId,
    emitidoEm: '2026-12-27T08:00:00-03:00',
    itens: [],
    valorTotal: 10,
    volumes: 1,
    pesoBrutoKg: 1,
    status,
    rotaId: null,
    xmlStoragePath: null,
    cdId: cd,
    ...extra,
  };
}

class RepositorioDeTeste extends RepositorioMemoria {
  override async listarUsuarios() {
    return [
      { id: 'mot-penedo', nome: `MOTORISTA ${MARCA.penedo}`, papel: 'motorista' as const, ativo: true, cdId: 'penedo' },
      { id: 'mot-palmeira', nome: `MOTORISTA ${MARCA.palmeira}`, papel: 'motorista' as const, ativo: true, cdId: 'palmeira' },
      { id: 'mot-novo', nome: 'MOTORISTA SEM CD', papel: 'motorista' as const, ativo: true },
    ];
  }
}

async function cenario() {
  const repo = new RepositorioDeTeste();
  repo.cds = {
    penedo: { nome: `CD ${MARCA.penedo}`, coordenada: { lat: -10.28, lng: -36.56 } },
    palmeira: { nome: `CD ${MARCA.palmeira}`, coordenada: { lat: -9.41, lng: -36.63 } },
  };
  for (const cd of ['penedo', 'palmeira'] as const) {
    const n = N[cd];
    await repo.salvarCliente(`${n}001`, cliente(cd));
    await repo.salvarCliente(`${n}002`, cliente(cd, { enderecoEmRevisao: cliente(cd).enderecoFiscal }));
    await repo.salvarCliente(`${n}003`, cliente(cd, { coordenada: null, statusMapeamento: 'nao_mapeado', completarDados: true }));
    await repo.salvarPedido(`5${n}0000001`, pedido(cd, `${n}001`, 'pronto_para_rota'));
    await repo.salvarPedido(
      `5${n}0000002`,
      pedido(cd, `${n}002`, 'pendente_de_decisao', { enderecoAnterior: cliente(cd).enderecoFiscal }),
    );
    await repo.salvarPedido(`5${n}0000003`, pedido(cd, `${n}003`, 'pendente_de_mapeamento'));
    await repo.salvarPedido(`5${n}0000004`, pedido(cd, `${n}001`, 'em_rota', { rotaId: ROTA[cd] }));
    await repo.salvarPedido(`5${n}0000005`, pedido(cd, `${n}001`, 'entregue', { rotaId: ROTA[cd] }));
    await repo.salvarPedido(`5${n}0000006`, pedido(cd, `${n}001`, 'retirada'));
    const parada = (pedidoId: string, status: ParadaRota['status']): ParadaRota => ({
      pedidoId,
      clienteId: `${n}001`,
      nome: MARCA[cd],
      endereco: 'RUA A',
      telefone: null,
      itens: [],
      volumes: 1,
      pesoBrutoKg: 1,
      coordenada: { lat: -10.28, lng: -36.56 },
      etaMin: 1,
      distanciaKm: 1,
      status,
    });
    const rota: Rota = {
      data: '2026-12-28',
      motoristaId: `mot-${cd}`,
      origemCdId: cd,
      origemNome: `CD ${MARCA[cd]}`,
      origemCoordenada: { lat: -10.28, lng: -36.56 },
      retornaAoCd: true,
      paradas: [parada(`5${n}0000004`, 'em_rota'), parada(`5${n}0000005`, 'entregue')],
      polylinePlanejada: 'abc',
      distanciaTotalKm: 10,
      duracaoTotalMin: 30,
      status: 'em_execucao',
      publicadaEm: '2026-12-28T08:00:00-03:00',
      concluidaEm: null,
    };
    await repo.salvarRota(ROTA[cd], rota);
    await repo.salvarPosicao(ROTA[cd], { lat: -10, lng: -36, precisaoM: 5, rumo: null, velocidadeMs: null, em: MARCA[cd], motoristaId: `mot-${cd}` });
    await repo.salvarTrilha(`t-${cd}`, { clienteId: `${n}001`, polyline: MARCA[cd], ativa: true, gravadaPor: `mot-${cd}`, gravadaEm: '2026-12-28T10:00:00Z' } as never);
    repo.entregas.push({
      pedidoId: `5${n}0000005`,
      rotaId: ROTA[cd],
      clienteId: `${n}001`,
      resultado: 'entregue',
      confirmadaEm: '2026-12-28T12:00:00.000Z',
      posicaoConfirmacao: null,
      gravadaPor: `mot-${cd}`,
      recebidoPor: MARCA[cd],
    });
  }
  // Sem CD reconhecido, e cliente que nunca teve pedido: só a conta geral vê.
  await repo.salvarCliente('9001', cliente('penedo', { nome: 'ORFA SEM PEDIDO' }));
  await repo.salvarPedido('590000001', pedido(null, '9001', 'pronto_para_rota'));
  const app = await criarApp({ repo, autenticador, osrm: {} as ClienteOsrm, geocodificador: { geocodificar: async () => null } as never });
  const chamar = (token: string, method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) =>
    app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });
  return { repo, app, chamar };
}

/** Tudo o que existe de um CD no banco, para provar que nada mudou. */
async function retrato(repo: RepositorioMemoria, cd: Cd): Promise<string> {
  const n = N[cd];
  return JSON.stringify([
    (await repo.listarPedidos()).filter((p) => p.cdId === cd),
    (await repo.listarClientes()).filter((c) => c.id.startsWith(n)),
    await repo.obterRota(ROTA[cd]),
    await repo.posicoesDasRotas([ROTA[cd]]),
  ]);
}

const LEITURAS: Array<['GET' | 'POST', string, object?]> = [
  ['GET', '/api/pedidos'],
  ['GET', '/api/pedidos?escopo=ativos'],
  ['GET', '/api/pedidos/busca?termo=777'],
  ['GET', '/api/decisoes'],
  ['GET', '/api/clientes'],
  ['POST', '/api/clientes/por-ids', { ids: ['1001', '2001', '1002', '2002', '9001'] }],
  ['GET', '/api/cds'],
  ['GET', '/api/usuarios'],
  ['GET', '/api/rotas'],
  ['GET', '/api/posicoes'],
  ['GET', '/api/acompanhamento'],
  ['GET', `/api/rotas/${ROTA.penedo}/entregas`],
  ['GET', `/api/rotas/${ROTA.palmeira}/entregas`],
  ['GET', '/api/trilhas'],
  ['GET', '/api/produtividade?desde=2026-12-01&ate=2026-12-31'],
];

for (const cd of ['penedo', 'palmeira'] as const) {
  const outro: Cd = cd === 'penedo' ? 'palmeira' : 'penedo';
  test(`conta de ${cd}: nenhuma leitura traz nada de ${outro}`, async () => {
    const { chamar, app } = await cenario();
    for (const [metodo, url, corpo] of LEITURAS) {
      const r = await chamar(cd, metodo, url, corpo);
      assert.equal(r.statusCode, 200, `${url}: ${r.body}`);
      for (const proibido of [MARCA[outro], `5${N[outro]}00000`, `"${N[outro]}001"`, ROTA[outro], 'SEM-CD', 'ORFA']) {
        assert.ok(!r.body.includes(proibido), `${url} vazou "${proibido}": ${r.body.slice(0, 300)}`);
      }
      if (!url.includes(ROTA[outro])) assert.ok(r.body.length > 20, `${url} veio vazio: ${r.body}`);
    }
    await app.close();
  });
}

test('conta de um CD continua vendo o SEU inteiro, e a geral vê os dois', async () => {
  const { chamar, app } = await cenario();
  const total = async (token: string, url: string) => (JSON.parse((await chamar(token, 'GET', url)).body) as unknown[]).length;
  assert.equal(await total('penedo', '/api/pedidos'), 6);
  assert.equal(await total('penedo', '/api/pedidos?escopo=ativos'), 5);
  assert.equal(await total('penedo', '/api/clientes'), 3);
  assert.equal(await total('penedo', '/api/rotas'), 1);
  assert.equal(await total('op-penedo', '/api/pedidos'), 6); // operador também é dividido
  assert.equal(await total('geral', '/api/pedidos'), 13);
  assert.equal(await total('geral', '/api/clientes'), 7);
  assert.equal(await total('geral', '/api/rotas'), 2);
  const json = async (token: string, url: string) => JSON.parse((await chamar(token, 'GET', url)).body);
  assert.deepEqual(await json('penedo', '/api/decisoes/pendentes'), { total: 1 });
  assert.deepEqual(await json('geral', '/api/decisoes/pendentes'), { total: 2 });
  assert.deepEqual(await json('penedo', '/api/geocodificacoes'), { restantes: 1 });
  assert.deepEqual(await json('geral', '/api/geocodificacoes'), { restantes: 2 });
  assert.deepEqual(Object.keys((await json('palmeira', '/api/acompanhamento')).posicoes), [ROTA.palmeira]);
  assert.equal((await json('penedo', '/api/rotas/agrupamento')).totalProntos, 1);
  // Motorista sem CD marcado aparece para os dois.
  assert.deepEqual((await json('penedo', '/api/usuarios')).map((u: { id: string }) => u.id), ['mot-penedo', 'mot-novo']);
  await app.close();
});

test('conta de Penedo não muda NADA de Palmeira, por endpoint nenhum', async () => {
  const { chamar, repo, app } = await cenario();
  const antes = await retrato(repo, 'palmeira');
  const rota = ROTA.palmeira;
  const origem = { lat: -10, lng: -36 };
  const recusas: Array<['POST' | 'DELETE', string, object?]> = [
    ['POST', '/api/pedidos/520000002/mudanca-endereco', { escolha: 'manter' }],
    ['POST', '/api/pedidos/520000002/mudanca-endereco', { escolha: 'remapear' }],
    ['POST', '/api/pedidos/520000001/modo-entrega', { escolha: 'retirada' }],
    ['POST', '/api/pedidos/520000002/endereco-entrega', { escolha: 'fiscal' }],
    ['DELETE', '/api/pedidos/520000001'],
    ['DELETE', '/api/pedidos/520000004'],
    ['DELETE', `/api/rotas/${rota}`],
    ['POST', '/api/clientes/2001/refazer-ponto'],
    ['POST', '/api/clientes/2003/dados', { telefone: '82999991234' }],
    ['POST', '/api/clientes/2001/endereco-conferido'],
    ['POST', `/api/rotas/${rota}/observacao`, { observacao: 'invadida' }],
    ['POST', `/api/rotas/${rota}/baixas`, { baixas: [{ pedidoId: '520000004', resultado: 'entregue' }] }],
    ['POST', `/api/rotas/${rota}/ordem-sugerida`, { origem }],
    ['POST', `/api/rotas/${rota}/rerota`, { origem, pedidoId: '520000004' }],
    ['POST', '/api/rotas/previa', { pedidoIds: ['520000001'], cdId: 'penedo' }],
    ['POST', '/api/rotas/previa', { pedidoIds: ['510000001'], cdId: 'palmeira' }],
    ['POST', '/api/rotas', { pedidoIds: ['520000001'], cdId: 'penedo', motoristaId: 'mot-penedo' }],
    ['POST', '/api/rotas', { pedidoIds: ['510000001'], cdId: 'palmeira', motoristaId: 'mot-penedo' }],
    ['POST', '/api/rotas', { pedidoIds: ['510000001'], cdId: 'penedo', motoristaId: 'mot-palmeira' }],
  ];
  for (const [metodo, url, corpo] of recusas) {
    const r = await chamar('penedo', metodo, url, corpo);
    assert.ok([400, 404].includes(r.statusCode), `${metodo} ${url} → ${r.statusCode} ${r.body}`);
    assert.ok(!r.body.includes(MARCA.palmeira), `${url} vazou: ${r.body}`);
  }
  // Estes respondem 200 e simplesmente não acham nada de lá.
  const liberacao = await chamar('penedo', 'POST', '/api/pedidos/liberacao', { pedidoIds: ['520000006'], acao: 'liberar' });
  assert.deepEqual(JSON.parse(liberacao.body), { alterados: [], recusados: [{ id: '520000006', motivo: 'não encontrado' }] });
  const aCompletar = await chamar('penedo', 'GET', '/api/clientes/a-completar?ids=1003,2003');
  assert.deepEqual(JSON.parse(aCompletar.body), { ids: ['1003'] });
  await chamar('penedo', 'POST', `/api/rotas/${rota}/reconciliar`);
  await chamar('penedo', 'POST', '/api/geocodificacoes', {});
  assert.equal(await retrato(repo, 'palmeira'), antes);
  await app.close();
});

test('o mesmo, no CD DELE, funciona: decisão, dados, baixa, apagar e desfazer', async () => {
  const { chamar, repo, app } = await cenario();
  const antes = await retrato(repo, 'palmeira');
  const ok = async (metodo: 'POST' | 'DELETE', url: string, corpo?: object) => {
    const r = await chamar('penedo', metodo, url, corpo);
    assert.equal(r.statusCode, 200, `${metodo} ${url} → ${r.body}`);
  };
  await ok('POST', '/api/pedidos/510000002/mudanca-endereco', { escolha: 'manter' });
  await ok('POST', '/api/clientes/1003/dados', { telefone: '82999991234' });
  await ok('POST', '/api/pedidos/liberacao', { pedidoIds: ['510000006'], acao: 'liberar' });
  await ok('POST', '/api/clientes/1001/refazer-ponto');
  await ok('POST', `/api/rotas/${ROTA.penedo}/observacao`, { observacao: 'levar troco' });
  await ok('POST', `/api/rotas/${ROTA.penedo}/baixas`, { baixas: [{ pedidoId: '510000004', resultado: 'entregue' }] });
  await ok('DELETE', '/api/pedidos/510000001');
  assert.equal((await repo.obterRota(ROTA.penedo))?.status, 'concluida');
  assert.equal(await repo.obterPedido('510000001'), null);
  assert.equal(await retrato(repo, 'palmeira'), antes);
  await app.close();
});

test('cliente com pedido nos DOIS CDs: os dois veem, e o ponto refeito realinha os pedidos de ambos', async () => {
  const { chamar, repo, app } = await cenario();
  await repo.salvarPedido('520000009', pedido('palmeira', '1001', 'pronto_para_rota'));
  const ids = JSON.parse((await chamar('palmeira', 'GET', '/api/clientes')).body).map((c: { id: string }) => c.id);
  assert.deepEqual(ids, ['1001', '2001', '2002', '2003']);
  assert.equal((await chamar('penedo', 'POST', '/api/clientes/1001/refazer-ponto')).statusCode, 200);
  // Sem isto o pedido de Palmeira ficaria "pronto" de um cliente sem ponto.
  assert.equal((await repo.obterPedido('520000009'))?.status, 'pendente_de_mapeamento');
  await app.close();
});

test('pedido daqui numa rota que parte do outro CD: apagar é recusado, a rota não fica com parada órfã', async () => {
  const { chamar, repo, app } = await cenario();
  await repo.salvarPedido('510000004', pedido('penedo', '1001', 'em_rota', { rotaId: ROTA.palmeira }));
  const r = await chamar('penedo', 'DELETE', '/api/pedidos/510000004');
  assert.equal(r.statusCode, 404);
  assert.match(JSON.parse(r.body).erro, /outro CD/);
  assert.ok(await repo.obterPedido('510000004'));
  await app.close();
});

test('acompanhamento de um CD ainda reconcilia a rota do OUTRO — só não a mostra', async () => {
  const { chamar, repo, app } = await cenario();
  // Confirmação do app de Palmeira que ficou de fora da rota.
  repo.entregas.push({ ...repo.entregas[1]!, pedidoId: '520000004' });
  const r = await chamar('penedo', 'GET', '/api/acompanhamento');
  assert.deepEqual(JSON.parse(r.body).rotas.map((x: { id: string }) => x.id), [ROTA.penedo]);
  assert.equal((await repo.obterPedido('520000004'))?.status, 'entregue');
  await app.close();
});

test('pedido digitado: conta de Penedo não digita para Palmeira', async () => {
  const { chamar, repo, app } = await cenario();
  const linha = { pedido: '530000001', notaFiscal: '190001', nome: 'NOVA CLIENTE', endereco: 'RUA B, 10', bairro: 'CENTRO', cidade: 'PENEDO', cep: '57200000', uf: 'AL' };
  const fora = await chamar('penedo', 'POST', '/api/pedidos/digitados', { ...linha, cdId: 'palmeira' });
  assert.equal(fora.statusCode, 403, fora.body);
  assert.equal(await repo.obterPedido('530000001'), null);
  const dentro = await chamar('penedo', 'POST', '/api/pedidos/digitados', { ...linha, cdId: 'penedo' });
  assert.equal(dentro.statusCode, 200, dentro.body);
  assert.equal((await repo.obterPedido('530000001'))?.cdId, 'penedo');
  await app.close();
});

test('CD que não existe vê vazio, e claim de CD num motorista não o tira da rota dele', async () => {
  const { chamar, app } = await cenario();
  assert.equal((await chamar('cd-que-nao-existe', 'GET', '/api/pedidos')).body, '[]');
  assert.equal((await chamar('cd-que-nao-existe', 'GET', '/api/clientes')).body, '[]');
  assert.equal((await chamar('motorista-palmeira', 'POST', `/api/rotas/${ROTA.palmeira}/reconciliar`)).statusCode, 200);
  await app.close();
});

test('claim: ausente é geral; torto é negado, nunca geral', () => {
  assert.equal(cdDoClaim(undefined), null);
  assert.equal(cdDoClaim(null), null);
  assert.equal(cdDoClaim('penedo'), 'penedo');
  for (const torto of ['', 'Penedo', 'a/b', 3, {}, ['penedo'], true]) assert.equal(cdDoClaim(torto), undefined);
});

test('criar-usuario para trocar a senha não transforma a conta de um CD em geral', () => {
  assert.deepEqual(claimsDaConta({ papel: 'admin', cd: 'penedo' }, 'admin', undefined), { papel: 'admin', cd: 'penedo' });
  assert.deepEqual(claimsDaConta({ papel: 'admin', cd: 'penedo' }, 'admin', null), { papel: 'admin' });
  assert.deepEqual(claimsDaConta({ papel: 'admin' }, 'admin', 'palmeira'), { papel: 'admin', cd: 'palmeira' });
  assert.deepEqual(claimsDaConta(undefined, 'admin', undefined), { papel: 'admin' });
  assert.deepEqual(claimsDaConta({ papel: 'motorista' }, 'motorista', 'penedo'), { papel: 'motorista' });
});
