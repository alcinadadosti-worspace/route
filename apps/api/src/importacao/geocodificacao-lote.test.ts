import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localizarEnderecos, type ResultadoLote } from './geocodificacao-lote.js';
import { RepositorioMemoria } from '../db/repositorio.js';
import { criarGeocodificadorGoogle, FalhaDeGeocodificacao, type Geocodificador } from '../geocodificacao/google.js';
import type { Cliente, Pedido } from '@rota/shared';

function clienteEm(municipio: string): Cliente {
  return {
    nome: 'REVENDEDORA',
    documentoMascarado: 'cód. 1',
    telefone: null,
    email: null,
    enderecoFiscal: {
      logradouro: 'POVOADO SEM MAPA',
      numero: 'S/N',
      bairro: 'ZONA RURAL',
      municipio,
      uf: 'AL',
      cep: '57270000',
    },
    coordenada: null,
    statusMapeamento: 'nao_mapeado',
    trilhaAtivaId: null,
    mapeadoPor: null,
    mapeadoEm: null,
    fotoReferenciaPath: null,
    observacoes: '',
  };
}

function pedidoDe(clienteId: string, status: Pedido['status'] = 'pendente_de_mapeamento'): Pedido {
  return {
    numeroNota: 1,
    serie: 1,
    numeroPedido: '1',
    lote: null,
    clienteId,
    emitidoEm: '2026-08-03T00:00:00-03:00',
    itens: [],
    valorTotal: 10,
    volumes: 1,
    pesoBrutoKg: 1,
    status,
    rotaId: null,
    xmlStoragePath: null,
  };
}

/** Geocodificador falso: localiza quem está em ACHAVEL, falha no resto. */
function geoQueFalhaEm(municipiosSemResultado: string[]): Geocodificador {
  return {
    async geocodificar(endereco) {
      if (municipiosSemResultado.includes(endereco.municipio)) return null;
      return {
        coordenada: { lat: -9.9, lng: -36.5 },
        precisa: true,
        municipioConfere: true,
      } as Awaited<ReturnType<Geocodificador['geocodificar']>>;
    },
  };
}

async function repoCom(clientes: Array<[string, Cliente]>, pedidos: Array<[string, Pedido]>) {
  const repo = new RepositorioMemoria();
  for (const [id, c] of clientes) await repo.salvarCliente(id, c);
  for (const [id, p] of pedidos) await repo.salvarPedido(id, p);
  return repo;
}

test('endereço que a Google NÃO acha não pode ser reprocessado para sempre', async () => {
  // O bug: `slice(0, limite)` pegava sempre os PRIMEIROS da fila. Quem falha
  // continua sem coordenada, volta ao começo, é cobrado de novo — e o laço do
  // painel nunca terminava. `pular` acumula as falhas e salta.
  const repo = await repoCom(
    [
      ['c1', clienteEm('LUGAR NENHUM')],
      ['c2', clienteEm('LUGAR NENHUM')],
      ['c3', clienteEm('ACHAVEL')],
    ],
    [
      ['p1', pedidoDe('c1')],
      ['p2', pedidoDe('c2')],
      ['p3', pedidoDe('c3')],
    ],
  );
  const geo = geoQueFalhaEm(['LUGAR NENHUM']);

  const l1 = await localizarEnderecos(repo, geo, { limite: 2, pular: 0 });
  assert.equal(l1.processados, 2);
  assert.equal(l1.semResultado, 2); // c1 e c2 falharam
  assert.equal(l1.restantes, 1); // sobrou c3

  // O painel salta as falhas: sem isto, este lote pegaria c1 e c2 DE NOVO.
  const l2 = await localizarEnderecos(repo, geo, { limite: 2, pular: l1.semResultado });
  assert.equal(l2.processados, 1);
  assert.equal(l2.geocodificados, 1); // chegou no c3
  assert.equal(l2.restantes, 0);
  assert.ok((await repo.obterCliente('c3'))!.coordenada);
});

test('localizar tira o pedido de "pendente de mapeamento" na mesma leva', async () => {
  const repo = await repoCom([['c1', clienteEm('ACHAVEL')]], [['p1', pedidoDe('c1')]]);
  const r = await localizarEnderecos(repo, geoQueFalhaEm([]), { limite: 10 });

  assert.equal(r.geocodificados, 1);
  assert.equal((await repo.obterPedido('p1'))!.status, 'pronto_para_rota');
});

test('quem só faz RETIRADA não é localizado — seria pagar por quem vem buscar', async () => {
  const repo = await repoCom(
    [
      ['c1', clienteEm('ACHAVEL')],
      ['c2', clienteEm('ACHAVEL')],
    ],
    [
      ['p1', pedidoDe('c1', 'retirada')],
      ['p2', pedidoDe('c2')],
    ],
  );
  const r = await localizarEnderecos(repo, geoQueFalhaEm([]), { limite: 10 });

  assert.equal(r.processados, 1); // só o c2
  assert.equal((await repo.obterCliente('c1'))!.coordenada, null);
  assert.ok((await repo.obterCliente('c2'))!.coordenada);
});

test('ponto APROXIMADO no município certo serve — é o caso rural', async () => {
  const repo = await repoCom([['c1', clienteEm('JUNQUEIRO')]], [['p1', pedidoDe('c1')]]);
  const geo: Geocodificador = {
    async geocodificar() {
      return {
        coordenada: { lat: -9.92, lng: -36.47 },
        precisa: false,
        municipioConfere: true,
      } as Awaited<ReturnType<Geocodificador['geocodificar']>>;
    },
  };
  const r = await localizarEnderecos(repo, geo, { limite: 10 });

  assert.equal(r.aproximados, 1);
  assert.equal((await repo.obterCliente('c1'))!.statusMapeamento, 'aproximado');
  assert.equal((await repo.obterPedido('p1'))!.status, 'pronto_para_rota');
});

test('ponto FORA do município é descartado — errado com cara de certo é pior que nada', async () => {
  const repo = await repoCom([['c1', clienteEm('JUNQUEIRO')]], [['p1', pedidoDe('c1')]]);
  const geo: Geocodificador = {
    async geocodificar() {
      return {
        coordenada: { lat: -9.66, lng: -35.73 },
        precisa: false,
        municipioConfere: false,
      } as Awaited<ReturnType<Geocodificador['geocodificar']>>;
    },
  };
  const r = await localizarEnderecos(repo, geo, { limite: 10 });

  assert.equal(r.semResultado, 1);
  assert.equal((await repo.obterCliente('c1'))!.coordenada, null);
});

test('sem geocodificador (dev/CI) não faz nada e não quebra', async () => {
  const repo = await repoCom([['c1', clienteEm('ACHAVEL')]], [['p1', pedidoDe('c1')]]);
  const r = await localizarEnderecos(repo, null);
  assert.equal(r.processados, 0);
  assert.equal(r.restantes, 0);
});

/* ---------- Varredura de 29/10/2026 ---------- */

test('falha PASSAGEIRA da Google não grava "sem resultado": o clique seguinte tenta de novo', async () => {
  // Sintoma: um timeout (ou a cota estourada) virava a marca permanente de
  // "a busca não achou" — depois que a Google voltava, nenhum clique buscava
  // mais aquele endereço, e o pedido ficava sem ponto para sempre.
  const repo = await repoCom(
    [
      ['c1', clienteEm('ACHAVEL')],
      ['c2', clienteEm('ACHAVEL')],
    ],
    [
      ['p1', pedidoDe('c1')],
      ['p2', pedidoDe('c2')],
    ],
  );
  let foraDoAr = true;
  const geo: Geocodificador = {
    async geocodificar(endereco) {
      if (foraDoAr) throw new Error('timeout');
      return geoQueFalhaEm([]).geocodificar(endereco);
    },
  };

  const l1 = await localizarEnderecos(repo, geo, { limite: 10 });
  assert.equal(l1.semResultado, 0, 'erro não é "sem resultado"');
  assert.equal(l1.falhas, 2, 'ficam para o próximo clique, sem marca');
  assert.equal(l1.processados, 0, 'nada concluído: o laço do painel para em vez de girar');
  assert.equal((await repo.obterCliente('c1'))!.buscaSemResultado ?? null, null);

  foraDoAr = false;
  const l2 = await localizarEnderecos(repo, geo, { limite: 10 });
  assert.equal(l2.geocodificados, 2);
  assert.equal((await repo.obterPedido('p1'))!.status, 'pronto_para_rota');
});

/** `fetch` falso com a resposta da Geocoding API; devolve o contador de chamadas. */
function comFetch(corpo: unknown, status = 200): { chamadas: () => number; restaurar: () => void } {
  const original = globalThis.fetch;
  let n = 0;
  globalThis.fetch = (async () => {
    n += 1;
    return new Response(JSON.stringify(corpo), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { chamadas: () => n, restaurar: () => (globalThis.fetch = original) };
}

for (const recusa of ['OVER_QUERY_LIMIT', 'REQUEST_DENIED']) {
  test(`${recusa} para o lote cedo e não grava a marca — não adianta seguir batendo`, async () => {
    const clientes: Array<[string, Cliente]> = [];
    const pedidos: Array<[string, Pedido]> = [];
    for (let i = 0; i < 25; i++) {
      clientes.push([`c${String(i).padStart(2, '0')}`, clienteEm('ACHAVEL')]);
      pedidos.push([`p${i}`, pedidoDe(`c${String(i).padStart(2, '0')}`)]);
    }
    const repo = await repoCom(clientes, pedidos);
    const fetchFalso = comFetch({ status: recusa, results: [] });
    try {
      const geo = criarGeocodificadorGoogle('chave-de-teste')!;
      const r = await localizarEnderecos(repo, geo, { limite: 100 });

      assert.ok(fetchFalso.chamadas() <= 10, `parou na primeira fatia (${fetchFalso.chamadas()} chamadas)`);
      assert.equal(r.semResultado, 0);
      assert.equal(r.falhas, 25);
      assert.equal(r.falha?.parouLote, true);
      assert.match(r.falha?.motivo ?? '', new RegExp(recusa));
      assert.equal(r.processados, 0, 'o painel para o laço');
      for (const [id] of clientes) assert.equal((await repo.obterCliente(id))!.buscaSemResultado ?? null, null);
    } finally {
      fetchFalso.restaurar();
    }
  });
}

test('ZERO_RESULTS continua sendo "sem resultado": grava a marca e o painel salta', async () => {
  const repo = await repoCom([['c1', clienteEm('LUGAR NENHUM')]], [['p1', pedidoDe('c1')]]);
  const fetchFalso = comFetch({ status: 'ZERO_RESULTS', results: [] });
  try {
    const r = await localizarEnderecos(repo, criarGeocodificadorGoogle('chave-de-teste'), { limite: 10 });
    assert.equal(r.semResultado, 1);
    assert.ok((await repo.obterCliente('c1'))!.buscaSemResultado?.chave);
  } finally {
    fetchFalso.restaurar();
  }
});

/**
 * O laço do painel (Importacao.tsx) com o cursor do contrato novo:
 * `pular += semResultado + falhas`, parando com `falha.parouLote`, ou com
 * `restantes` ou `processados` em zero.
 */
async function cliqueDoPainel(repo: RepositorioMemoria, geo: Geocodificador) {
  let pular = 0;
  let feitos = 0;
  let semResultado = 0;
  let falhas = 0;
  let voltas = 0;
  let falha: ResultadoLote['falha'];
  for (;;) {
    voltas += 1;
    assert.ok(voltas < 50, 'o laço do painel tem de terminar');
    const r = await localizarEnderecos(repo, geo, { pular });
    feitos += r.geocodificados + r.aproximados;
    semResultado += r.semResultado;
    falhas += r.falhas;
    pular += r.semResultado + r.falhas;
    falha = r.falha ?? falha;
    if (r.falha?.parouLote) break;
    if (r.restantes === 0 || r.processados === 0) break;
  }
  return { feitos, semResultado, falhas, falha, voltas };
}

/** Cliente `i` com endereço próprio (o nº da casa identifica a chamada). */
function clienteN(i: number): Cliente {
  const c = clienteEm('PENEDO');
  return { ...c, enderecoFiscal: { ...c.enderecoFiscal, logradouro: `RUA ${i}`, numero: String(i) } };
}

test('cursor do painel: sem resultado e falhas passageiras intercalados — cada um olhado UMA vez por clique, e o clique seguinte retenta só as falhas', async () => {
  // Sintoma (revisor, 29/10): com `pular += semResultado` só, a falha
  // passageira ficava na fila intercalada com os "sem resultado" — metade das
  // falhas nunca era retentada, o painel dizia "150 a busca não achou" (eram
  // 100) e o último lote respondia `restantes: 0` com 150 clientes sem ponto.
  const N = 300;
  const clientes: Array<[string, Cliente]> = [];
  const pedidos: Array<[string, Pedido]> = [];
  for (let i = 0; i < N; i++) {
    const id = `c${String(i).padStart(3, '0')}`;
    clientes.push([id, clienteN(i)]);
    pedidos.push([`p${i}`, pedidoDe(id)]);
  }
  const repo = await repoCom(clientes, pedidos);
  const chamadas = new Map<number, number>();
  const geo: Geocodificador = {
    async geocodificar(e) {
      const i = Number(e.numero);
      const n = (chamadas.get(i) ?? 0) + 1;
      chamadas.set(i, n);
      if (i % 3 === 0) return null; // ZERO_RESULTS: definitivo
      if (i % 3 === 1 && n === 1) throw new FalhaDeGeocodificacao('HTTP 500', false); // só na 1ª tentativa
      return { coordenada: { lat: -10.28 - i / 1e4, lng: -36.58 - i / 1e4 }, precisa: true, municipioConfere: true };
    },
  };

  const c1 = await cliqueDoPainel(repo, geo);
  assert.deepEqual(
    { feitos: c1.feitos, semResultado: c1.semResultado, falhas: c1.falhas },
    { feitos: 100, semResultado: 100, falhas: 100 },
  );
  assert.equal(c1.falha?.parouLote, false);
  assert.equal(chamadas.size, N, 'ninguém saltado');
  assert.ok([...chamadas.values()].every((n) => n === 1), 'ninguém buscado duas vezes no mesmo clique');

  const c2 = await cliqueDoPainel(repo, geo);
  assert.deepEqual(
    { feitos: c2.feitos, semResultado: c2.semResultado, falhas: c2.falhas },
    { feitos: 100, semResultado: 100, falhas: 0 },
  );
  for (const [i, n] of chamadas) assert.equal(n, i % 3 === 0 ? 1 : i % 3 === 1 ? 2 : 1, `cliente ${i}`);
  const semPonto = (await repo.listarClientes()).filter((c) => !c.coordenada).length;
  assert.equal(semPonto, 100, 'sobram só os que a Google não acha');
});

test('cursor do painel: pedido de cliente sem documento não desalinha o cursor', async () => {
  const clientes: Array<[string, Cliente]> = [];
  const pedidos: Array<[string, Pedido]> = [['p-orfao', pedidoDe('c000-sem-doc')]];
  for (let i = 1; i <= 5; i++) {
    clientes.push([`c00${i}`, clienteN(i)]);
    pedidos.push([`p${i}`, pedidoDe(`c00${i}`)]);
  }
  const repo = await repoCom(clientes, pedidos);
  // Quantas vezes cada cliente caiu num lote neste clique: o cursor certo
  // põe cada um em UM lote só.
  const vezesNoLote = new Map<string, number>();
  const porIds = repo.clientesPorIds.bind(repo);
  repo.clientesPorIds = async (ids) => {
    for (const id of ids) vezesNoLote.set(id, (vezesNoLote.get(id) ?? 0) + 1);
    return porIds(ids);
  };
  const geo: Geocodificador = {
    async geocodificar() {
      return null;
    },
  };
  let pular = 0;
  let semResultado = 0;
  for (let volta = 0; volta < 20; volta++) {
    const r = await localizarEnderecos(repo, geo, { pular, limite: 2 });
    semResultado += r.semResultado;
    pular += r.semResultado + r.falhas;
    if (r.restantes === 0 || r.processados === 0) break;
  }
  for (const [id] of clientes) assert.equal(vezesNoLote.get(id), 1, `${id} num lote só`);
  // O órfão conta como "sem resultado" (não há o que buscar), uma vez.
  assert.equal(semResultado, 6);
});

test('Google recusando (REQUEST_DENIED): o lote devolve o MOTIVO e que parou — o painel mostra erro, não "concluída"', async () => {
  const clientes: Array<[string, Cliente]> = [];
  const pedidos: Array<[string, Pedido]> = [];
  for (let i = 0; i < 250; i++) {
    const id = `c${String(i).padStart(3, '0')}`;
    clientes.push([id, clienteN(i)]);
    pedidos.push([`p${i}`, pedidoDe(id)]);
  }
  const repo = await repoCom(clientes, pedidos);
  let chamadas = 0;
  const geo: Geocodificador = {
    async geocodificar() {
      chamadas += 1;
      throw new FalhaDeGeocodificacao('REQUEST_DENIED', true);
    },
  };

  const r = await localizarEnderecos(repo, geo);
  assert.equal(r.falha?.parouLote, true);
  assert.match(r.falha?.motivo ?? '', /REQUEST_DENIED/);
  assert.equal(r.falhas, 100, 'o lote inteiro fica para depois, sem marca');
  assert.equal(r.semResultado, 0);
  assert.ok(chamadas <= 10);

  const clique = await cliqueDoPainel(repo, geo);
  assert.equal(clique.voltas, 1, 'o painel para na primeira volta');
});

test('timeout: a falha vem com motivo e NÃO parou o lote', async () => {
  const repo = await repoCom([['c1', clienteEm('ACHAVEL')]], [['p1', pedidoDe('c1')]]);
  const r = await localizarEnderecos(repo, {
    async geocodificar() {
      throw new Error('fetch failed');
    },
  });
  assert.equal(r.falhas, 1);
  assert.equal(r.falha?.parouLote, false);
  assert.ok(r.falha?.motivo && !/undefined/.test(r.falha.motivo));
});

test('localizar não devolve o ponto que o Admin descartou', async () => {
  // Sintoma: "refazer ponto" com a Google fora do ar, e o próximo "Localizar"
  // gravava de novo como exato o mesmo ponto errado que acabara de ser descartado.
  const descartado = { lat: -9.9, lng: -36.5 };
  const repo = await repoCom(
    [['c1', { ...clienteEm('ACHAVEL'), pontoDescartado: descartado }]],
    [['p1', pedidoDe('c1')]],
  );
  const r = await localizarEnderecos(repo, geoQueFalhaEm([]), { limite: 10 });

  assert.equal(r.geocodificados, 0);
  assert.equal(r.semResultado, 1);
  assert.equal((await repo.obterCliente('c1'))!.coordenada, null);
  assert.equal((await repo.obterPedido('p1'))!.status, 'pendente_de_mapeamento');
});
