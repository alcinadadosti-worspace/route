import type {
  BaixaPedida,
  CentroDistribuicao,
  Cliente,
  Entrega,
  Pedido,
  PosicaoMotorista,
  PreviaRota,
  RelatorioImportacao,
  RevendedoraCandidata,
  GrupoSugerido,
  PedidoDigitado,
  RelatorioProdutividade,
  Rota,
  Usuario,
} from '@rota/shared';
import { auth } from './firebase';
import { comecarAtividade } from './atividade';
import type { RespostaDoLote } from './localizacao';
import type { RotaAcompanhada } from './acompanhamento';

const BASE = import.meta.env.VITE_API_URL ?? 'http://localhost:3000';

/**
 * fetch com o ID token do Firebase (a API exige `Authorization: Bearer` em
 * /api/*). `getIdToken()` devolve um token válido, renovando sozinho quando
 * perto de expirar — não precisamos gerir validade aqui.
 */
/**
 * Sem resposta nenhuma (rede caiu, ou o proxy do Render cortou a conexão
 * enquanto a API acordava). O navegador diz só "Failed to fetch", em inglês e
 * sem dizer o que fazer.
 */
export const SEM_RESPOSTA =
  'Sem resposta do servidor — a conexão caiu ou ele está acordando (leva até 1 min). Tente de novo.';

async function apiFetch(url: string, init: RequestInit = {}): Promise<Response> {
  // Ação (não leitura): o painel mostra "Processando…" enquanto ela espera.
  const metodo = (init.method ?? 'GET').toUpperCase();
  const terminar = metodo === 'GET' ? null : comecarAtividade();
  try {
    const token = await auth.currentUser?.getIdToken();
    const headers = new Headers(init.headers);
    if (token) headers.set('Authorization', `Bearer ${token}`);
    try {
      return await fetch(url, { ...init, headers });
    } catch {
      throw new Error(SEM_RESPOSTA);
    }
  } finally {
    terminar?.();
  }
}

/**
 * Resposta de GET: o erro que a API escreveu no corpo vale mais que o status
 * genérico — um 400 de validação virava "Falha na requisição (HTTP 400)".
 */
async function lerResposta<T>(resposta: Response): Promise<T> {
  if (resposta.ok) return resposta.json() as Promise<T>;
  let erro: string | undefined;
  try {
    erro = (JSON.parse(await resposta.text()) as { erro?: string })?.erro;
  } catch {
    erro = undefined;
  }
  throw new Error(erro ?? erroHttp(resposta.status));
}

/** `cdSemMotorista`: o CD que o operador escolheu para romaneio impresso sem motorista. */
export async function importarArquivos(arquivos: File[], cdSemMotorista?: string): Promise<RelatorioImportacao> {
  const form = new FormData();
  for (const arquivo of arquivos) form.append('arquivos', arquivo, arquivo.name);
  const consulta = cdSemMotorista ? `?cdSemMotorista=${encodeURIComponent(cdSemMotorista)}` : '';
  let resposta: Response;
  try {
    resposta = await apiFetch(`${BASE}/api/importacoes${consulta}`, { method: 'POST', body: form });
  } catch (e) {
    // O servidor pode ter gravado tudo antes de a conexão cair: dizer que
    // reenviar é seguro (o repetido é ignorado) evita o operador achar que
    // perdeu a importação — ou ter medo de duplicar.
    throw new Error(`${e instanceof Error ? e.message : SEM_RESPOSTA} A importação pode ter sido gravada: reenviar o mesmo arquivo é seguro — o que já entrou conta como repetido.`);
  }
  // Era a ÚNICA chamada que não passava por `erroHttp`: um 403 aparecia como
  // "Importação falhou (HTTP 403)", que não diz que o problema é a conta.
  return lerResposta(resposta);
}

/**
 * `ativos`: sem os ENTREGUES (o histórico, que cresce a cada entrega e a
 * montagem não usa). Sem escopo, tudo — para as abas que mostram o histórico.
 */
export async function listarPedidos(escopo?: 'ativos'): Promise<Array<{ id: string } & Pedido>> {
  const resposta = await apiFetch(`${BASE}/api/pedidos${escopo ? `?escopo=${escopo}` : ''}`);
  return lerResposta(resposta);
}

/** Busca exata no histórico — nº do pedido, da nota, do romaneio, código do site. */
export async function buscarPedidosPorCodigo(termo: string): Promise<Array<{ id: string } & Pedido>> {
  const resposta = await apiFetch(`${BASE}/api/pedidos/busca?termo=${encodeURIComponent(termo)}`);
  return lerResposta(resposta);
}

/** Os pedidos esperando decisão e só os clientes deles (aba Decisões). */
export async function obterDecisoes(): Promise<{
  pedidos: Array<{ id: string } & Pedido>;
  clientes: Array<{ id: string } & Cliente>;
}> {
  const resposta = await apiFetch(`${BASE}/api/decisoes`);
  return lerResposta(resposta);
}

/** O pedido digitado à mão (a linha da folha): entra como uma importação. */
export async function digitarPedido(campos: PedidoDigitado): Promise<RelatorioImportacao> {
  return post(`${BASE}/api/pedidos/digitados`, campos);
}

/** Dos clientes passados, os que ainda esperam dados (telefone, referência). */
export async function clientesAindaACompletar(ids: string[]): Promise<string[]> {
  const resposta = await apiFetch(`${BASE}/api/clientes/a-completar?ids=${encodeURIComponent(ids.join(','))}`);
  return (await lerResposta<{ ids: string[] }>(resposta)).ids;
}

/** Busca na base de revendedoras (nome que começa com o termo, ou código). */
export async function buscarNaBase(termo: string): Promise<RevendedoraCandidata[]> {
  const resposta = await apiFetch(`${BASE}/api/revendedoras?busca=${encodeURIComponent(termo)}`);
  return lerResposta(resposta);
}

export async function contarBase(): Promise<number> {
  const resposta = await apiFetch(`${BASE}/api/revendedoras/total`);
  return (await lerResposta<{ total: number }>(resposta)).total;
}

/** Quantos pedidos esperam decisão — o número no ícone da aba Decisões. */
export async function contarDecisoesPendentes(): Promise<number> {
  const resposta = await apiFetch(`${BASE}/api/decisoes/pendentes`);
  return (await lerResposta<{ total: number }>(resposta)).total;
}

export async function listarClientes(): Promise<Array<{ id: string } & Cliente>> {
  const resposta = await apiFetch(`${BASE}/api/clientes`);
  return lerResposta(resposta);
}

/** Só estes clientes, frescos (ver a recarga parcial da aba Rotas). */
export async function clientesPorIds(ids: string[]): Promise<Array<{ id: string } & Cliente>> {
  if (ids.length === 0) return [];
  return post(`${BASE}/api/clientes/por-ids`, { ids });
}

/** RF-25: produtividade por motorista na janela pedida (calculada no servidor). */
export async function obterProdutividade(
  desde: string,
  ate: string,
): Promise<RelatorioProdutividade> {
  const resposta = await apiFetch(
    `${BASE}/api/produtividade?desde=${encodeURIComponent(desde)}&ate=${encodeURIComponent(ate)}`,
  );
  if (!resposta.ok) {
    const texto = await resposta.text();
    let erro: string | undefined;
    try {
      erro = texto ? JSON.parse(texto).erro : undefined;
    } catch {
      erro = undefined;
    }
    throw new Error(erro ?? erroHttp(resposta.status));
  }
  return resposta.json();
}

export async function listarCds(): Promise<Record<string, CentroDistribuicao>> {
  const resposta = await apiFetch(`${BASE}/api/cds`);
  return lerResposta(resposta);
}

export async function previaDeRota(entrada: {
  pedidoIds: string[];
  cdId: string;
  retornaAoCd: boolean;
  ordemManual?: boolean;
}): Promise<PreviaRota> {
  return post(`${BASE}/api/rotas/previa`, entrada);
}

export async function listarUsuarios(): Promise<Array<{ id: string } & Usuario>> {
  const resposta = await apiFetch(`${BASE}/api/usuarios`);
  return lerResposta(resposta);
}

export async function listarRotas(): Promise<Array<{ id: string } & Rota>> {
  const resposta = await apiFetch(`${BASE}/api/rotas`);
  return lerResposta(resposta);
}

/** Motivo, hora e posição de cada confirmação — o que a parada não guarda. */
export async function listarEntregasDaRota(rotaId: string): Promise<Entrega[]> {
  const resposta = await apiFetch(`${BASE}/api/rotas/${encodeURIComponent(rotaId)}/entregas`);
  return lerResposta(resposta);
}

/** Traz para a rota as confirmações do app que ficaram de fora (ver `confirmacoesForaDaRota`). */
export async function reconciliarRota(rotaId: string): Promise<{ aplicadas: number }> {
  const resposta = await apiFetch(`${BASE}/api/rotas/${encodeURIComponent(rotaId)}/reconciliar`, { method: 'POST' });
  return lerResposta(resposta);
}

export async function publicarRota(entrada: {
  pedidoIds: string[];
  /** Pedidos sem ponto que vão como exceção (fora da ordem e do traçado). */
  excecaoIds?: string[];
  cdId: string;
  retornaAoCd: boolean;
  motoristaId: string;
  /** Sai no rodapé do PDF. */
  observacao?: string;
}): Promise<{ rotaId: string; rota: Rota }> {
  return post(`${BASE}/api/rotas`, entrada);
}

/** Troca a observação do rodapé do PDF de uma rota já publicada. */
export async function trocarObservacaoDaRota(rotaId: string, observacao: string | null): Promise<string | null> {
  const r = await post<{ observacao: string | null }>(`${BASE}/api/rotas/${encodeURIComponent(rotaId)}/observacao`, {
    observacao,
  });
  return r.observacao;
}

/** Baixa da rota em PDF: o que o motorista entregou, registrado na volta. */
export async function darBaixa(
  rotaId: string,
  baixas: BaixaPedida[],
): Promise<{ rota: Rota; entregues: string[]; devolvidos: string[] }> {
  return post(`${BASE}/api/rotas/${encodeURIComponent(rotaId)}/baixas`, { baixas });
}

/** Seção 8.4: Admin Estoque escolhe qual endereço vale quando a nota traz entrega
 * em local diverso. `coordenada` é o pin ajustado no mapa (só para 'entrega'). */
export async function decidirEnderecoEntrega(
  pedidoId: string,
  escolha: 'fiscal' | 'entrega',
  coordenada?: { lat: number; lng: number } | null,
): Promise<{ status: string }> {
  return post(`${BASE}/api/pedidos/${encodeURIComponent(pedidoId)}/endereco-entrega`, {
    escolha,
    coordenada: coordenada ?? null,
  });
}

/** Seção 8.3: o cadastro mudou de endereço e o cliente já tinha ponto. 'manter'
 * mantém o ponto; 'remapear' descarta pin/trilha e reclassifica pelo novo. */
export async function decidirMudancaEndereco(
  pedidoId: string,
  escolha: 'manter' | 'remapear',
): Promise<{ status: string }> {
  return post(`${BASE}/api/pedidos/${encodeURIComponent(pedidoId)}/mudanca-endereco`, { escolha });
}

/**
 * Localiza no mapa um LOTE de endereços pendentes. A busca é paga e lenta —
 * ~1300 endereços num ciclo — então roda fora da importação, em lotes, com o
 * painel repetindo enquanto `restantes` for maior que zero.
 */
/** Quantos clientes esperam a busca de endereço — sem buscar nada. */
export async function contarEnderecosALocalizar(): Promise<{ restantes: number }> {
  return lerResposta(await apiFetch(`${BASE}/api/geocodificacoes`));
}

export async function localizarEnderecos(pular = 0): Promise<RespostaDoLote> {
  return post(`${BASE}/api/geocodificacoes`, { pular });
}

/**
 * Rota × retirada: o `modFrete` da nota sugere que a revendedora vem buscar no
 * CD, e o Admin Estoque confirma. Reversível enquanto o pedido não saiu.
 */
/** Libera para a rota (ou devolve) o que o ERP deixou fora da montagem. */
export async function alterarLiberacao(
  pedidoIds: string[],
  acao: 'liberar' | 'devolver',
): Promise<{
  alterados: Array<{ id: string; status: string }>;
  recusados: Array<{ id: string; motivo: string }>;
}> {
  return post(`${BASE}/api/pedidos/liberacao`, { pedidoIds, acao });
}

export async function decidirModoEntrega(
  pedidoId: string,
  escolha: 'rota' | 'retirada',
): Promise<{ status: string }> {
  return post(`${BASE}/api/pedidos/${encodeURIComponent(pedidoId)}/modo-entrega`, { escolha });
}

/**
 * Apaga uma nota. Estando numa rota publicada, a parada sai da rota junto (e a
 * rota some se era a última). Só o que já foi executado em campo é intocável.
 * O cliente e o que ele ensinou sobre o local ficam.
 */
export async function apagarPedido(pedidoId: string): Promise<{ rotaApagada: string | null }> {
  return apagar<{ rotaApagada: string | null }>(`${BASE}/api/pedidos/${encodeURIComponent(pedidoId)}`);
}

/** Desfaz uma rota publicada: os pedidos voltam a ficar disponíveis. */
export async function apagarRota(rotaId: string): Promise<void> {
  await apagar(`${BASE}/api/rotas/${encodeURIComponent(rotaId)}`);
}

async function apagar<T>(url: string): Promise<T> {
  const resposta = await apiFetch(url, { method: 'DELETE' });
  const texto = await resposta.text();
  let dados: any = null;
  try {
    dados = texto ? JSON.parse(texto) : null;
  } catch {
    dados = null;
  }
  if (!resposta.ok) throw new Error(dados?.erro ?? erroHttp(resposta.status));
  return dados as T;
}

/**
 * RF-23: descarta o ponto do cliente e reclassifica pelo endereço atual. É a
 * saída para pin marcado no lugar errado — depois de `mapeado`, o app do
 * motorista não oferece mais o ajuste. Preserva foto e observações do local.
 */
export async function refazerPontoDoCliente(clienteId: string): Promise<{ status: string }> {
  return post(`${BASE}/api/clientes/${encodeURIComponent(clienteId)}/refazer-ponto`, {});
}

/** Tira a cliente da lista de "endereço desatualizado" (corrigido no ERP). */
export async function dispensarEnderecoDesatualizado(clienteId: string): Promise<{ ok: true }> {
  return post(`${BASE}/api/clientes/${encodeURIComponent(clienteId)}/endereco-conferido`, {});
}

/** O que o Admin Estoque acrescenta ao cliente do romaneio fora da base. Corpo
 * vazio = "não tenho mais dados" (só tira o cliente da lista). */
export interface DadosDoCliente {
  telefone?: string;
  observacoes?: string;
  /** Da revendedora da base que o Admin reconheceu como esta pessoa. */
  papel?: string | null;
  /** Código da revendedora reconhecida; null DESLIGA a ligação feita antes. */
  codigo?: string | null;
}

export async function salvarDadosDoCliente(
  clienteId: string,
  dados: DadosDoCliente,
): Promise<{ id: string } & Cliente> {
  return post(`${BASE}/api/clientes/${encodeURIComponent(clienteId)}/dados`, dados);
}

/** Revendedoras da base com o mesmo nome do cliente (a mesma cidade primeiro). */
export async function candidatasDoCliente(clienteId: string): Promise<RevendedoraCandidata[]> {
  const resposta = await apiFetch(`${BASE}/api/clientes/${encodeURIComponent(clienteId)}/candidatas`);
  return lerResposta(resposta);
}

async function post<T>(url: string, corpo: unknown): Promise<T> {
  const resposta = await apiFetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(corpo),
  });
  // O corpo pode não ser JSON (ex.: página 502/504 HTML do gateway no cold-start
  // do Render): lê como texto e tenta parsear, sem estourar um SyntaxError cru
  // que esconderia o status HTTP real.
  const texto = await resposta.text();
  let dados: any = null;
  try {
    dados = texto ? JSON.parse(texto) : null;
  } catch {
    dados = null;
  }
  if (!resposta.ok) {
    const pendentes = dados?.pendentes?.length
      ? ` — pendentes: ${dados.pendentes.map((p: { nome: string }) => p.nome).join(', ')}`
      : '';
    throw new Error(`${dados?.erro ?? erroHttp(resposta.status)}${pendentes}`);
  }
  return dados as T;
}

/** Mensagem amigável por status — não culpa "a API caiu" num 401/403 de auth. */
function erroHttp(status: number): string {
  if (status === 401) return 'Sessão expirada — entre novamente.';
  if (status === 403) {
    return 'Sem permissão: esta conta não é de Admin Estoque. Saia e entre com a conta do Admin Estoque.';
  }
  if (status >= 500) return `Serviço indisponível (HTTP ${status}) — pode estar reiniciando.`;
  return `Falha na requisição (HTTP ${status}).`;
}

/**
 * Sugestão de regiões para montar as rotas do dia — o passo antes de otimizar
 * a ordem. Não grava nada: cada grupo é uma seleção pronta que o operador
 * aceita ou ignora.
 */
export async function agruparPorRegiao(
  cdId?: string,
): Promise<{ grupos: GrupoSugerido[]; totalProntos: number }> {
  const q = cdId ? `?cdId=${encodeURIComponent(cdId)}` : '';
  const resposta = await apiFetch(`${BASE}/api/rotas/agrupamento${q}`);
  return lerResposta(resposta);
}

/**
 * Acompanhamento ao vivo: o que muda enquanto o motorista roda (status da rota
 * e das paradas) mais a posição. Leve de propósito — sem o traçado, que não
 * muda e é o campo pesado.
 */
export interface Acompanhamento {
  rotas: RotaAcompanhada[];
  posicoes: Record<string, PosicaoMotorista>;
}

export async function obterAcompanhamento(): Promise<Acompanhamento> {
  const resposta = await apiFetch(`${BASE}/api/acompanhamento`);
  return lerResposta(resposta);
}

/** Última posição dos motoristas nas rotas em execução (seção 11.4). */
export async function listarPosicoes(): Promise<Record<string, PosicaoMotorista>> {
  const resposta = await apiFetch(`${BASE}/api/posicoes`);
  if (!resposta.ok) throw new Error(erroHttp(resposta.status));
  const dados = (await resposta.json()) as { posicoes: Record<string, PosicaoMotorista> };
  return dados.posicoes ?? {};
}
