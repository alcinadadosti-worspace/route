import type { EnderecoFiscal, StatusMapeamento } from './tipos.js';

/**
 * Heurística de zona rural (seção 9, passo 2): endereço com marca EXPLÍCITA de
 * zona rural pula a geocodificação e vai direto para `pendente_de_mapeamento`.
 * O resto é geocodificado — o filtro de precisão do geocodificador (rejeita
 * resultado "APPROXIMATE" e município fora do esperado) é quem decide se o
 * ponto presta. NÃO se usa `cep.endsWith('000')`: em cidades menores (Penedo,
 * Coruripe) o CEP genérico da cidade termina em 000 e vale para endereços
 * URBANOS também — usar o CEP marcava rua urbana como rural e ela nunca
 * ganhava coordenada.
 */
const PREFIXOS_RURAIS = ['POVOADO', 'SITIO', 'FAZENDA', 'ASSENTAMENTO', 'ENGENHO', 'ROD', 'RODOVIA', 'KM'];

export function ehEnderecoRural(endereco: EnderecoFiscal): boolean {
  const bairro = normalizar(endereco.bairro);
  if (bairro.includes('ZONA RURAL') || bairro.includes('POVOADO')) return true;

  const logradouro = normalizar(endereco.logradouro);
  return PREFIXOS_RURAIS.some((p) => logradouro === p || logradouro.startsWith(p + ' '));
}

/**
 * Dois endereços apontam para lugares diferentes o suficiente para roteirizar?
 * Compara logradouro+número+bairro+município+UF+CEP normalizados (o CEP só pelos
 * dígitos, então `57200-000` == `57200000`). Usado para decidir se o bloco
 * `<entrega>` da NF-e diverge do endereço fiscal — quando diverge, o pedido vai
 * para a decisão do Admin Estoque em vez de roteirizar no palpite (seção 8.4).
 */
export function enderecosDivergem(a: EnderecoFiscal, b: EnderecoFiscal): boolean {
  if (normalizar(a.uf ?? '') !== normalizar(b.uf ?? '')) return true;
  // Rua e bairro pelo TEXTO SEM PONTUAÇÃO nem espaço, como a cidade: o
  // cadastro grava "CONJ.EXEMPLO DAS FLORES" e a Plataforma Logística imprime
  // "CONJEXEMPLO DAS FLORES" — a mesma casa abriu revisão no romaneio de
  // 21/12/2026, as 3 notas da cliente foram para Decisões e o pin do cadastro
  // ficou em risco de ser descartado por um ponto.
  if (chaveDeMunicipio(a.logradouro ?? '') !== chaveDeMunicipio(b.logradouro ?? '')) return true;
  if (chaveDeMunicipio(a.bairro ?? '') !== chaveDeMunicipio(b.bairro ?? '')) return true;
  // A cidade pela chave de cidade: o próprio ERP grava "OLHO D'ÁGUA GRANDE"
  // (312 pedidos de 2026) e "OLHO DÁGUA GRANDE" (55, CD Penedo). Com
  // `normalizar`, a mesma casa na outra grafia abria revisão de endereço,
  // mandava o pedido para Decisões e descartava o pin do cadastro.
  if (chaveDeMunicipio(a.municipio ?? '') !== chaveDeMunicipio(b.municipio ?? '')) return true;
  // O NÚMERO DA CASA, não o texto: na planilha o "número" é o complemento
  // inteiro ("149 CASA", "149 PRÓXIMO AO MERCADINHO"), e o mesmo endereço
  // escrito de dois jeitos abria uma revisão falsa que prendia o pedido na aba
  // Decisões. "S/N", "SN" e "S\N" também são o mesmo (sem número).
  if (numeroDaCasa(a.numero) !== numeroDaCasa(b.numero)) return true;

  // CEP só desempata quando os DOIS lados têm: um <entrega> que repete o endereço
  // mas omite o CEP (opcional) não deve virar divergência falsa; dois CEPs
  // diferentes de fato, sim. (Complemento não entra — apto/bloco é o mesmo ponto.)
  const cepA = (a.cep ?? '').replace(/\D/g, '');
  const cepB = (b.cep ?? '').replace(/\D/g, '');
  return cepA !== '' && cepB !== '' && cepA !== cepB;
}

/** Primeiro número do campo, sem zeros à esquerda; '' quando não há número. */
export function numeroDaCasa(numero: string | null | undefined): string {
  const m = /\d+/.exec(numero ?? '');
  return m ? m[0].replace(/^0+(?=\d)/, '') : '';
}

/** O endereço como a busca o vê — muda a chave, muda a busca. */
export function chaveDeEndereco(e: EnderecoFiscal): string {
  return [e.logradouro, e.numero, e.bairro, e.municipio, e.uf, (e.cep ?? '').replace(/\D/g, '')]
    .map((c) => normalizar(c ?? ''))
    .join('|');
}

/**
 * Ponto de entrega ainda não confiável — precisa ser estabelecido/refinado em
 * campo (gravando a trilha na 1ª viagem). Vale para 'nao_mapeado' (sem ponto) e
 * 'aproximado' (ponto grosseiro do geocodificador); 'geocodificado' e 'mapeado'
 * já são pontos bons. Usado pelo app do motorista para ligar o "navegar e mapear".
 */
export function precisaMapearEmCampo(status: StatusMapeamento): boolean {
  return status === 'nao_mapeado' || status === 'aproximado';
}

/**
 * Carga da nota em texto — "1 vol · 3,113 kg".
 *
 * Cerca de um terço das notas reais chega com `qVol=0` e `pesoB=0.000`: o ERP
 * emissor preenche a estrutura com zeros. Mostrar "0 vol · 0.000 kg" se lê como
 * "não tem nada para levar", ou como defeito do sistema. Cada parte só aparece
 * quando existe de verdade; não havendo nenhuma, diz que a NOTA não informou —
 * o problema é de lá, e quem carrega o caminhão precisa saber disso.
 */
export function formatarCarga(volumes: number, pesoBrutoKg: number): string {
  const partes: string[] = [];
  if (Number.isFinite(volumes) && volumes > 0) partes.push(`${volumes} vol`);
  if (Number.isFinite(pesoBrutoKg) && pesoBrutoKg > 0) {
    partes.push(`${pesoBrutoKg.toFixed(3).replace('.', ',')} kg`);
  }
  return partes.length > 0 ? partes.join(' · ') : 'vol/peso não informado';
}

/** A nota trouxe alguma informação de carga? */
export function temCarga(volumes: number, pesoBrutoKg: number): boolean {
  return (
    (Number.isFinite(volumes) && volumes > 0) ||
    (Number.isFinite(pesoBrutoKg) && pesoBrutoKg > 0)
  );
}

/**
 * A parada ainda exige mapeamento em campo? Quando o doc do cliente está no
 * aparelho (o normal — a rota pré-carrega os dossiês), ele é a VERDADE: reflete
 * o pin confirmado agora mesmo, aqui ou por outro motorista. A flag
 * denormalizada na parada é o fallback para quando o doc não chegou — é só para
 * isso que ela existe (seção 12, camada 2).
 *
 * Consultar a flag primeiro deixava a parada presa em "mapear no local" depois
 * do pin confirmado: reentrar na navegação pedia o pin de novo e recomeçava a
 * gravação da trilha, porque a flag da rota publicada nunca muda.
 */
export function paradaPrecisaMapear(
  precisaMapearDaParada: boolean | undefined,
  statusDoCliente: StatusMapeamento | null | undefined,
): boolean {
  if (statusDoCliente) return precisaMapearEmCampo(statusDoCliente);
  return precisaMapearDaParada ?? false;
}

/** Caixa alta sem acentos, espaçamento colapsado — tolerante ao texto livre da NF-e. */
export function normalizar(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Chave para comparar NOMES DE CIDADE vindos de fontes diferentes: além de
 * acento e caixa, ignora apóstrofo, hífen, ponto e espaço. A planilha do ERP
 * escreve "OLHO DÁGUA GRANDE" e o Google "Olho d'Água Grande" — com
 * `normalizar` puro, a busca de endereço descartava o ponto como "cidade
 * errada", o pedido ficava sem ponto e nem entrava como exceção da cidade.
 */
export function chaveDeMunicipio(nome: string): string {
  return normalizar(nome).replace(/[^A-Z0-9]/g, '');
}
