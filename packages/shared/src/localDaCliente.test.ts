import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  avisoDeLocalConfirmado,
  clientesComEnderecoDesatualizado,
  decidirLocalDaEntrega,
  enderecoDesatualizadoM,
  JANELA_MESMO_PONTO_MS,
  leituraParaOLocal,
  modoSugerido,
  paradaPrecisaConfirmarLocal,
  pontoDaParada,
  progressoDoMapeamento,
  type LeituraDoLocal,
} from './localDaCliente.js';
import type { Cliente, EnderecoFiscal, StatusMapeamento } from './tipos.js';

const AGORA = Date.parse('2026-11-16T14:00:00.000Z');
// ~0,0009° de latitude ≈ 100 m.
const PORTA = { lat: -9.4100, lng: -36.6300 };
const RUA_DO_ROMANEIO = { lat: -9.4280, lng: -36.6300 }; // ~2 km ao sul

function leitura(extra: Partial<LeituraDoLocal> = {}): LeituraDoLocal {
  return { ...PORTA, precisaoM: 8, t: AGORA - 5_000, ...extra };
}

function cliente(statusMapeamento: StatusMapeamento, coordenada = RUA_DO_ROMANEIO) {
  return { statusMapeamento, coordenada: statusMapeamento === 'nao_mapeado' ? null : coordenada };
}

function decidir(extra: Partial<Parameters<typeof decidirLocalDaEntrega>[0]> = {}) {
  return decidirLocalDaEntrega({
    resultado: 'entregue',
    clienteId: 'ana',
    entregaEmOutroLocal: false,
    marcarLocal: true,
    cliente: cliente('geocodificado'),
    leitura: leitura(),
    agoraMs: AGORA,
    precisaoMaximaM: 25,
    ultimaMarcacao: null,
    ...extra,
  });
}

test('entrega na porta de cliente achada pelo endereço marca o local e mede o endereço velho', () => {
  const d = decidir();
  assert.equal(d.acao, 'marcar');
  if (d.acao !== 'marcar') return;
  assert.deepEqual(d.ponto, PORTA);
  assert.deepEqual(d.pontoDoEndereco, RUA_DO_ROMANEIO);
  assert.ok(d.distanciaDoEnderecoM! > 1900 && d.distanciaDoEnderecoM! < 2100);
});

test('aproximado e sem ponto também marcam, mas não acusam endereço velho', () => {
  for (const status of ['aproximado', 'nao_mapeado'] as const) {
    const d = decidir({ cliente: cliente(status) });
    assert.equal(d.acao, 'marcar', status);
    if (d.acao !== 'marcar') continue;
    // O aproximado é o centro do povoado: longe dele não diz nada do endereço.
    assert.equal(d.pontoDoEndereco, null, status);
    assert.equal(d.distanciaDoEnderecoM, null, status);
  }
});

test('só ENTREGUE marca — ausente se registra do carro, não localizado é não ter achado a casa', () => {
  for (const resultado of ['ausente', 'nao_localizado', 'recusa'] as const) {
    assert.deepEqual(decidir({ resultado }), { acao: 'nada', motivo: 'nao-entregue' });
  }
});

test('entrega em local escolhido pelo escritório não vira a casa da cliente', () => {
  assert.deepEqual(decidir({ entregaEmOutroLocal: true }), { acao: 'nada', motivo: 'outro-local' });
});

test('sem o doc da cliente não grava às cegas', () => {
  assert.deepEqual(decidir({ cliente: null }), { acao: 'nada', motivo: 'sem-cliente' });
});

test('o motorista desmarcou "estou na porta" — confirmação dada de longe', () => {
  assert.deepEqual(decidir({ marcarLocal: false }), { acao: 'nada', motivo: 'motorista-recusou' });
});

test('GPS ruim, ausente ou velho não marca: pin errado mente para sempre', () => {
  assert.deepEqual(decidir({ leitura: null }), { acao: 'nada', motivo: 'sem-gps' });
  assert.deepEqual(decidir({ leitura: leitura({ precisaoM: 40 }) }), { acao: 'nada', motivo: 'gps-impreciso' });
  // Leitura de rede (±2 km) "na porta".
  assert.deepEqual(decidir({ leitura: leitura({ precisaoM: 2000 }) }), { acao: 'nada', motivo: 'gps-impreciso' });
  // Leitura de 3 min atrás: o motorista andou.
  assert.deepEqual(decidir({ leitura: leitura({ t: AGORA - 3 * 60_000 }) }), { acao: 'nada', motivo: 'sem-gps' });
  assert.deepEqual(decidir({ leitura: leitura({ lat: Number.NaN }) }), { acao: 'nada', motivo: 'sem-gps' });
  // Exatamente no teto ainda vale.
  assert.equal(decidir({ leitura: leitura({ precisaoM: 25 }) }).acao, 'marcar');
});

test('local já confirmado não é sobrescrito; entregar longe dele é divergência a avisar', () => {
  assert.deepEqual(decidir({ cliente: cliente('mapeado', PORTA) }), { acao: 'nada', motivo: 'ja-confirmado' });
  const d = decidir({ cliente: cliente('mapeado', RUA_DO_ROMANEIO) });
  assert.equal(d.acao, 'divergente');
  // Sem GPS bom não há o que comparar: segue sem aviso.
  assert.deepEqual(
    decidir({ cliente: cliente('mapeado', RUA_DO_ROMANEIO), leitura: leitura({ precisaoM: 300 }) }),
    { acao: 'nada', motivo: 'ja-confirmado' },
  );
  // O checkbox nem aparece para quem já tem local — não pode mudar nada aqui.
  assert.equal(decidir({ cliente: cliente('mapeado', RUA_DO_ROMANEIO), marcarLocal: false }).acao, 'divergente');
});

test('outra cliente marcada no mesmo ponto há pouco: pergunta (mesma casa ou confirmação do caminhão?)', () => {
  const ultima = { clienteId: 'bia', nome: 'BIA', ponto: { lat: PORTA.lat + 0.0001, lng: PORTA.lng }, emMs: AGORA - 60_000 };
  const d = decidir({ ultimaMarcacao: ultima });
  assert.equal(d.acao, 'perguntar');
  if (d.acao === 'perguntar') assert.equal(d.outraCliente, 'BIA');

  // A mesma cliente (outro pedido dela) não é suspeita.
  assert.equal(decidir({ ultimaMarcacao: { ...ultima, clienteId: 'ana' } }).acao, 'marcar');
  // Passada a janela, é outra parada da rota.
  assert.equal(decidir({ ultimaMarcacao: { ...ultima, emMs: AGORA - JANELA_MESMO_PONTO_MS - 1 } }).acao, 'marcar');
  // Vizinha a 100 m: outro lugar.
  assert.equal(
    decidir({ ultimaMarcacao: { ...ultima, ponto: { lat: PORTA.lat + 0.0009, lng: PORTA.lng } } }).acao,
    'marcar',
  );
});

test('leitura do local: a MAIS RECENTE dentro do teto, não a mais precisa', () => {
  // ±4 m na rua, 40 s atrás (comprovante aberto ainda no caminhão) × ±15 m na
  // porta, agora: vale a da porta.
  const naRua = leitura({ precisaoM: 4, t: AGORA - 40_000, lat: -9.4 });
  const naPorta = leitura({ precisaoM: 15, t: AGORA - 1_000 });
  assert.equal(leituraParaOLocal([naRua, naPorta], AGORA, 25), naPorta);
  // A de agora, ainda que menos precisa, vence a melhor que envelheceu.
  const velha = leitura({ precisaoM: 3, t: AGORA - 3 * 60_000 });
  assert.equal(leituraParaOLocal([velha, naPorta], AGORA, 25), naPorta);
  // Só leitura de rede (±1,5 km): devolve a mais recente, para a decisão dizer "impreciso".
  const rede = leitura({ precisaoM: 1500, t: AGORA - 500 });
  assert.equal(leituraParaOLocal([null, rede, undefined], AGORA, 25), rede);
  // Leitura recente ruim não esconde uma boa um pouco mais velha.
  assert.equal(leituraParaOLocal([rede, naPorta], AGORA, 25), naPorta);
  assert.equal(leituraParaOLocal([velha, leitura({ lat: Number.NaN })], AGORA, 25), null);
  assert.equal(leituraParaOLocal([], AGORA, 25), null);
});

test('leitura no teto que uma mais NOVA desmente não vira o local', () => {
  // Comprovante aberto no caminhão (±4 m), 150 m a pé até a porta, confirma
  // embaixo do alpendre (±30 m): o pin ia para o caminhão.
  const noCaminhao = leitura({ precisaoM: 4, t: AGORA - 60_000, lat: PORTA.lat - 0.00135 });
  const subindo = leitura({ precisaoM: 30, t: AGORA - 20_000, lat: PORTA.lat - 0.0003 });
  const naPorta = leitura({ precisaoM: 30, t: AGORA - 2_000 });
  const escolhida = leituraParaOLocal([noCaminhao, subindo, naPorta], AGORA, 25);
  assert.equal(escolhida, naPorta);
  // E a decisão vira "GPS impreciso", não um pin a 150 m.
  assert.deepEqual(decidir({ leitura: escolhida }), { acao: 'nada', motivo: 'gps-impreciso' });
  // Leitura nova de rede (±1,5 km) não desmente a boa.
  const rede = leitura({ precisaoM: 1500, t: AGORA - 500, lat: PORTA.lat + 0.01 });
  const boa = leitura({ precisaoM: 6, t: AGORA - 10_000 });
  assert.equal(leituraParaOLocal([boa, rede], AGORA, 25), boa);
  // Andando até a porta com GPS bom, a da porta vale (é a mais nova no teto).
  const chegando = leitura({ precisaoM: 12, t: AGORA - 1_000 });
  assert.equal(leituraParaOLocal([noCaminhao, chegando], AGORA, 25), chegando);
});

test('parada pede confirmação de local enquanto o local não for mapeado', () => {
  assert.equal(paradaPrecisaConfirmarLocal(false, 'geocodificado'), true);
  assert.equal(paradaPrecisaConfirmarLocal(true, 'aproximado'), true);
  assert.equal(paradaPrecisaConfirmarLocal(true, 'mapeado'), false);
  // Sem o doc do cliente, a flag da publicação (só sabe do aproximado).
  assert.equal(paradaPrecisaConfirmarLocal(true, undefined), true);
  assert.equal(paradaPrecisaConfirmarLocal(undefined, null), false);
});

test('endereço desatualizado só com local confirmado longe do ponto PRECISO do endereço', () => {
  const base = { statusMapeamento: 'mapeado' as const, coordenada: PORTA, pontoDoEndereco: RUA_DO_ROMANEIO };
  assert.ok(enderecoDesatualizadoM(base)! > 1900);
  assert.equal(enderecoDesatualizadoM({ ...base, pontoDoEndereco: { lat: PORTA.lat + 0.0005, lng: PORTA.lng } }), null);
  assert.equal(enderecoDesatualizadoM({ ...base, pontoDoEndereco: null }), null);
  assert.equal(enderecoDesatualizadoM({ ...base, pontoDoEndereco: undefined }), null);
  assert.equal(enderecoDesatualizadoM({ ...base, statusMapeamento: 'geocodificado' }), null);

  const lista = clientesComEnderecoDesatualizado([
    { ...base, mapeadoEm: '2026-11-10T10:00:00Z', nome: 'velha' },
    { ...base, pontoDoEndereco: null, mapeadoEm: '2026-11-12T10:00:00Z', nome: 'sem' },
    { ...base, mapeadoEm: '2026-11-14T10:00:00Z', nome: 'nova' },
  ]);
  assert.deepEqual(lista.map((c) => c.nome), ['nova', 'velha']);
});

test('aviso de local confirmado na aba Decisões não some com o "Já corrigi"', () => {
  const base = { statusMapeamento: 'mapeado' as const, coordenada: PORTA, pontoDoEndereco: RUA_DO_ROMANEIO };
  assert.ok(avisoDeLocalConfirmado(base)!.distanciaM! > 1900);
  // "Já corrigi" zerou a pista: o local continua confirmado, o aviso fica.
  assert.deepEqual(avisoDeLocalConfirmado({ ...base, pontoDoEndereco: null }), { distanciaM: null });
  // Confirmado perto do endereço: avisa sem distância.
  assert.deepEqual(
    avisoDeLocalConfirmado({ ...base, pontoDoEndereco: { lat: PORTA.lat + 0.0005, lng: PORTA.lng } }),
    { distanciaM: null },
  );
  assert.equal(avisoDeLocalConfirmado({ ...base, statusMapeamento: 'geocodificado' }), null);
  assert.equal(avisoDeLocalConfirmado({ ...base, coordenada: null }), null);
});

function comCidade(municipio: string, status: StatusMapeamento, emRota = true): Pick<Cliente, 'statusMapeamento' | 'enderecoFiscal' | 'visivelPara'> {
  const enderecoFiscal = { logradouro: 'R', numero: '1', bairro: 'B', municipio, uf: 'AL', cep: '' } as EnderecoFiscal;
  return { statusMapeamento: status, enderecoFiscal, visivelPara: emRota ? { m1: true } : {} };
}

test('progresso conta só quem já esteve em rota, por cidade, com a que mais falta primeiro', () => {
  const p = progressoDoMapeamento([
    comCidade('IGACI', 'mapeado'),
    comCidade('Igaci', 'aproximado'),
    comCidade('IGACI', 'nao_mapeado'),
    comCidade('PALMEIRA DOS ÍNDIOS', 'mapeado'),
    comCidade('PALMEIRA DOS INDIOS', 'geocodificado'),
    // Só retira no CD: nunca vai ser visitada.
    comCidade('IGACI', 'nao_mapeado', false),
  ]);
  assert.equal(p.total, 5);
  assert.equal(p.confirmados, 2);
  assert.deepEqual(
    p.cidades.map((c) => [c.cidade, c.confirmados, c.total]),
    [
      ['IGACI', 1, 3],
      ['PALMEIRA DOS ÍNDIOS', 1, 2],
    ],
  );
});

test('modo sugerido: automatizada só com a maior parte dos locais confirmada', () => {
  assert.equal(modoSugerido(0, 42), 'propria');
  assert.equal(modoSugerido(33, 42), 'propria');
  assert.equal(modoSugerido(34, 42), 'automatizada');
  assert.equal(modoSugerido(0, 0), 'propria');
});

test('onde é a parada: o local da cliente manda, menos na entrega em outro local', () => {
  const publicado = { lat: -9.4, lng: -36.6 };
  const casa = { lat: -9.42, lng: -36.62 };
  assert.deepEqual(pontoDaParada({ coordenada: publicado }, { coordenada: casa }), casa);
  assert.deepEqual(pontoDaParada({ coordenada: publicado }, null), publicado);
  assert.deepEqual(pontoDaParada({ coordenada: publicado }, { coordenada: null }), publicado);
  assert.deepEqual(pontoDaParada({ coordenada: publicado, entregaEmOutroLocal: true }, { coordenada: casa }), publicado);
});
