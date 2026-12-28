import { FieldPath, getFirestore, type BulkWriter, type Firestore, type Transaction } from 'firebase-admin/firestore';
import type {
  CentroDistribuicao,
  Cliente,
  ConfigGeral,
  Entrega,
  Pedido,
  PosicaoMotorista,
  Rota,
  StatusMapeamento,
  StatusPedido,
  Trilha,
  TrilhaBruta,
  Usuario,
} from '@rota/shared';
import type {
  ConflitoPublicacao,
  EscritaTransacao,
  LeituraTransacao,
  PedidoCancelado,
  Repositorio,
  Revendedora,
} from './repositorio.js';
import { clientesDaRota } from './repositorio.js';
import { appFirebase } from '../firebase.js';
import { comVersaoDoPainel } from '../rotas/versao-painel.js';

/**
 * Persistência real no Firestore (Admin SDK — seção 6 da especificação).
 * Sem credenciais Firebase, retorna null e a API cai no repositório em
 * memória (o App admin é compartilhado com a autenticação — ver firebase.ts).
 */
export function criarRepositorioFirestore(): Repositorio | null {
  const app = appFirebase();
  if (!app) return null;

  const db = getFirestore(app);
  // Campos opcionais ausentes (ex.: enderecoFiscal.complemento) viram undefined
  // no modelo; o Firestore rejeitaria o documento sem esta opção.
  db.settings({ ignoreUndefinedProperties: true });
  return new RepositorioFirestore(db);
}

/**
 * BulkWriter com a falha DITA. Com `void escritor.set(...)`, uma escrita
 * recusada (id reservado como `__1__`, doc > 1 MiB, cota esgotada depois das
 * retentativas) rejeitava uma promessa que ninguém esperava: o Node encerrava
 * o processo por `unhandledRejection` — a API caía para todos, motorista
 * incluído — e, antes disso, a importação já tinha respondido "importado".
 * Agora cada promessa é esperada, e a primeira falha vira erro de quem chamou.
 */
async function gravarTudoOuFalhar(
  db: Firestore,
  montar: (escritor: BulkWriter) => Array<Promise<unknown>>,
): Promise<void> {
  const escritor = db.bulkWriter();
  const falhas: unknown[] = [];
  const promessas = montar(escritor).map((p) => p.catch((e: unknown) => void falhas.push(e)));
  await escritor.close();
  await Promise.all(promessas);
  if (falhas.length > 0) {
    const primeira = falhas[0] instanceof Error ? falhas[0].message : String(falhas[0]);
    throw new Error(`${falhas.length} gravação(ões) recusada(s) pelo banco — a última remessa NÃO foi gravada inteira (${primeira})`);
  }
}

/**
 * O texto pode ser id de documento? `documentId() in [...]` com UM valor que
 * não pode ("540000002/1", "__1__") faz o banco recusar a consulta INTEIRA — e
 * a importação, que consulta os códigos de todas as linhas antes de validar
 * cada uma, virava 500 para a remessa toda em vez de recusar só a linha torta.
 * Um código assim nunca é id gravado, então tirá-lo da consulta não muda nada.
 */
function podeSerIdDeDocumento(texto: string): boolean {
  return (
    texto.length > 0 &&
    Buffer.byteLength(texto) <= 1500 &&
    !texto.includes('/') &&
    texto !== '.' &&
    texto !== '..' &&
    !/^__.*__$/.test(texto)
  );
}

/** Transação recusada por ter perdido a disputa (ver `transacao`). */
function transacaoInvalidada(erro: unknown): boolean {
  const e = erro as { code?: unknown; message?: unknown } | null;
  return e?.code === 3 && /transaction (is invalid or closed|has expired)|no longer valid/i.test(String(e.message ?? ''));
}

class RepositorioFirestore implements Repositorio {
  constructor(private db: Firestore) {}

  /**
   * `runTransaction` que também repete a transação recusada por ter perdido a
   * disputa para outra (baixa × desfazer na mesma rota): a leitura seguinte
   * dela pode voltar INVALID_ARGUMENT ("transaction is invalid or closed"), e o
   * SDK só repete sozinho o ABORTED — o operador recebia 500 numa corrida que
   * bastava repetir. Medido no emulador: 1 a 2 em cada 20 corridas desfazer ×
   * baixa; 0 em 40 com isto. Repetir é seguro porque a função da transação não
   * tem efeito fora do retorno.
   */
  private async transacao<T>(fn: (t: Transaction) => Promise<T>): Promise<T> {
    for (let tentativa = 1; ; tentativa++) {
      try {
        return await this.db.runTransaction(fn);
      } catch (erro) {
        if (tentativa >= 3 || !transacaoInvalidada(erro)) throw erro;
      }
    }
  }

  private get clientes() {
    return this.db.collection('clientes');
  }

  private get pedidos() {
    return this.db.collection('pedidos');
  }

  async obterCliente(clienteId: string): Promise<Cliente | null> {
    const doc = await this.clientes.doc(clienteId).get();
    return doc.exists ? (doc.data() as Cliente) : null;
  }

  async salvarCliente(clienteId: string, cliente: Cliente): Promise<void> {
    await this.clientes.doc(clienteId).set(cliente);
  }

  async obterPedido(chaveAcesso: string): Promise<Pedido | null> {
    const doc = await this.pedidos.doc(chaveAcesso).get();
    return doc.exists ? (doc.data() as Pedido) : null;
  }

  async salvarPedido(chaveAcesso: string, pedido: Pedido): Promise<void> {
    await this.pedidos.doc(chaveAcesso).set(pedido);
  }

  async apagarPedido(chaveAcesso: string): Promise<void> {
    await this.pedidos.doc(chaveAcesso).delete();
  }

  async apagarPedidoSe(chaveAcesso: string, condicao: (pedido: Pedido) => boolean): Promise<boolean> {
    const ref = this.pedidos.doc(chaveAcesso);
    return this.transacao(async (t) => {
      const doc = await t.get(ref);
      if (doc.exists && !condicao(doc.data() as Pedido)) return false;
      if (doc.exists) t.delete(ref);
      return true;
    });
  }

  async listarClientes(): Promise<Array<{ id: string } & Cliente>> {
    const resposta = await this.clientes.get();
    return resposta.docs.map((d) => ({ id: d.id, ...(d.data() as Cliente) }));
  }

  /**
   * `BulkWriter` do Admin SDK: ele agrupa e paraleliza as escritas sozinho, com
   * retentativa embutida. É o que torna viável importar 2000 linhas dentro de
   * uma requisição HTTP — doc a doc eram ~67 s só de latência (medido), e o
   * proxy do Render cortava antes de terminar.
   */
  async gravarEmLote(
    escritas: Array<
      | { colecao: 'clientes'; id: string; dados: Partial<Cliente>; merge?: boolean }
      | { colecao: 'pedidos'; id: string; dados: Pedido }
    >,
  ): Promise<void> {
    if (escritas.length === 0) return;
    await gravarTudoOuFalhar(this.db, (escritor) =>
      escritas.map((e) => {
        const ref = this.db.collection(e.colecao).doc(e.id);
        return e.colecao === 'clientes' && e.merge
          ? escritor.set(ref, e.dados as Record<string, unknown>, { merge: true })
          : escritor.set(ref, e.dados as Record<string, unknown>);
      }),
    );
  }

  /** `select()` sem campos traz só os IDs: o dedupe de uma remessa não precisa
   * do conteúdo dos documentos, e trafegar 2000 pedidos inteiros seria caro. */
  async idsDePedidos(): Promise<Set<string>> {
    const resposta = await this.pedidos.select().get();
    return new Set(resposta.docs.map((d) => d.id));
  }

  /** `getAll` busca os N documentos numa ida só (a cota conta por documento,
   * mas a latência é de uma viagem). Vazio devolve vazio — `getAll()` sem
   * referências rejeita no Admin SDK. */
  async chavesDePedidos(): Promise<{ ids: Set<string>; idPorNumero: Map<string, string> }> {
    // `select` só do necessário: o mesmo custo de leitura do `idsDePedidos`.
    const resposta = await this.pedidos.select('numeroPedido', 'codigoExterno').get();
    const idPorNumero = new Map<string, string>();
    for (const d of resposta.docs) {
      const { numeroPedido, codigoExterno } = d.data() as { numeroPedido?: string | null; codigoExterno?: string };
      if (numeroPedido) idPorNumero.set(numeroPedido, d.id);
      // O pedido do site da planilha também responde pelo código da folha.
      if (codigoExterno) idPorNumero.set(codigoExterno, d.id);
    }
    return { ids: new Set(resposta.docs.map((d) => d.id)), idPorNumero };
  }

  async chavesDosCodigos(codigos: string[]): Promise<{ ids: Set<string>; idPorNumero: Map<string, string> }> {
    const unicos = [...new Set(codigos.filter(Boolean))];
    const ids = new Set<string>();
    const idPorNumero = new Map<string, string>();
    // `in` aceita 30 valores; cobra-se o documento ACHADO (mínimo 1 por
    // consulta) — código novo não custa leitura, ao contrário de um `getAll`.
    // As fatias em paralelo: a planilha do ciclo tem ~2000 linhas, e 67 idas
    // em série ao banco não cabiam no tempo do proxy.
    const fatias: string[][] = [];
    for (let i = 0; i < unicos.length; i += 30) fatias.push(unicos.slice(i, i + 30));
    const procurados = new Set(unicos);
    const respostas = await Promise.all(
      fatias.flatMap((fatia) => {
        const comoId = fatia.filter(podeSerIdDeDocumento);
        return [
          ...(comoId.length > 0
            ? [this.pedidos.where(FieldPath.documentId(), 'in', comoId).select('numeroPedido', 'codigoExterno').get()]
            : []),
          this.pedidos.where('numeroPedido', 'in', fatia).select('numeroPedido', 'codigoExterno').get(),
          this.pedidos.where('codigoExterno', 'in', fatia).select('numeroPedido', 'codigoExterno').get(),
        ];
      }),
    );
    for (const r of respostas) {
      for (const d of r.docs) {
        if (procurados.has(d.id)) ids.add(d.id);
        const { numeroPedido, codigoExterno } = d.data() as { numeroPedido?: string | null; codigoExterno?: string };
        if (numeroPedido && procurados.has(numeroPedido)) idPorNumero.set(numeroPedido, d.id);
        if (codigoExterno && procurados.has(codigoExterno)) idPorNumero.set(codigoExterno, d.id);
      }
    }
    return { ids, idPorNumero };
  }

  async pedidosAtivos(): Promise<Array<{ id: string } & Pedido>> {
    // Sem `orderBy` na consulta: com `!=` ele exigiria índice composto. Ordena aqui.
    const r = await this.pedidos.where('status', '!=', 'entregue').get();
    return r.docs
      .map((d) => ({ ...(d.data() as Pedido), id: d.id }))
      .sort((a, b) => (b.emitidoEm ?? '').localeCompare(a.emitidoEm ?? ''));
  }

  async pedidosPorCodigo(codigo: string): Promise<Array<{ id: string } & Pedido>> {
    const consultas = [
      this.pedidos.where(FieldPath.documentId(), '==', codigo).get(),
      this.pedidos.where('numeroPedido', '==', codigo).get(),
      this.pedidos.where('codigoExterno', '==', codigo).get(),
      this.pedidos.where('romaneio', '==', codigo).get(),
    ];
    if (/^\d{1,9}$/.test(codigo)) consultas.push(this.pedidos.where('numeroNota', '==', Number(codigo)).get());
    const porId = new Map<string, { id: string } & Pedido>();
    for (const r of await Promise.all(consultas)) {
      for (const d of r.docs) porId.set(d.id, { ...(d.data() as Pedido), id: d.id });
    }
    return [...porId.values()];
  }

  async contarPedidosComStatus(status: StatusPedido, cdId?: string): Promise<number> {
    // Duas igualdades: atendidas pelos índices automáticos de campo único.
    const doStatus = this.pedidos.where('status', '==', status);
    const r = await (cdId ? doStatus.where('cdId', '==', cdId) : doStatus).count().get();
    return r.data().count;
  }

  async idsDeClientesDoCd(cdId: string): Promise<Set<string>> {
    const r = await this.pedidos.where('cdId', '==', cdId).select('clienteId').get();
    return new Set(r.docs.map((d) => (d.data() as { clienteId: string }).clienteId));
  }

  async pedidosComStatus(status: StatusPedido): Promise<Array<{ id: string } & Pedido>> {
    const r = await this.pedidos.where('status', '==', status).get();
    return r.docs.map((d) => ({ ...(d.data() as Pedido), id: d.id }));
  }

  async clientesComEnderecoEmRevisao(): Promise<Array<{ id: string } & Cliente>> {
    // `!= null` deixa de fora o campo ausente e o null: índice automático.
    const r = await this.clientes.where('enderecoEmRevisao', '!=', null).get();
    return r.docs.map((d) => ({ ...(d.data() as Cliente), id: d.id }));
  }

  async pedidosDoCliente(clienteId: string): Promise<Array<{ id: string } & Pedido>> {
    // Igualdade num campo: atendida pelo índice automático de campo único.
    const r = await this.pedidos.where('clienteId', '==', clienteId).get();
    return r.docs.map((d) => ({ ...(d.data() as Pedido), id: d.id }));
  }

  async clientesNasLatitudes(lats: number[]): Promise<Array<{ id: string } & Cliente>> {
    const unicas = [...new Set(lats)];
    const saida: Array<{ id: string } & Cliente> = [];
    // `in` aceita até 30 valores por consulta.
    for (let i = 0; i < unicas.length; i += 30) {
      const r = await this.clientes.where('coordenada.lat', 'in', unicas.slice(i, i + 30)).get();
      for (const d of r.docs) saida.push({ ...(d.data() as Cliente), id: d.id });
    }
    return saida;
  }

  async atualizarClientesSe(
    alteracoes: Array<{ id: string; seStatus: StatusMapeamento[]; dados: Partial<Cliente> }>,
  ): Promise<string[]> {
    const pulados: string[] = [];
    for (let i = 0; i < alteracoes.length; i += 200) {
      const fatia = alteracoes.slice(i, i + 200);
      const desta = await this.transacao(async (t) => {
        const docs = await t.getAll(...fatia.map((a) => this.clientes.doc(a.id)));
        const fora: string[] = [];
        docs.forEach((doc, j) => {
          const a = fatia[j]!;
          const status = doc.exists ? (doc.data() as Cliente).statusMapeamento : null;
          if (!status || !a.seStatus.includes(status)) fora.push(a.id);
          else t.set(doc.ref, a.dados as Record<string, unknown>, { merge: true });
        });
        return fora;
      });
      pulados.push(...desta);
    }
    return pulados;
  }

  async clientesPorIds(ids: string[]): Promise<Array<{ id: string } & Cliente>> {
    if (ids.length === 0) return [];
    const docs = await this.db.getAll(...ids.map((id) => this.clientes.doc(id)));
    return docs
      .filter((d) => d.exists)
      .map((d) => ({ ...(d.data() as Cliente), id: d.id }));
  }

  async atualizarPedidosSeStatus(
    alteracoes: Array<{ id: string; statusEsperado: StatusPedido; dados: Pedido }>,
  ): Promise<string[]> {
    const conflitos: string[] = [];
    // Em fatias: a lista de liberação marca centenas de uma vez, e uma
    // transação só seguraria tudo — e repetiria tudo — a cada disputa.
    for (let i = 0; i < alteracoes.length; i += 200) {
      const fatia = alteracoes.slice(i, i + 200);
      const desta = await this.transacao(async (t) => {
        const docs = await t.getAll(...fatia.map((a) => this.pedidos.doc(a.id)));
        const pulados: string[] = [];
        docs.forEach((doc, j) => {
          const a = fatia[j]!;
          if (!doc.exists || (doc.data() as Pedido).status !== a.statusEsperado) pulados.push(a.id);
          else t.set(doc.ref, a.dados);
        });
        return pulados;
      });
      conflitos.push(...desta);
    }
    return conflitos;
  }

  async idsDeCancelados(): Promise<Set<string>> {
    const resposta = await this.db.collection('pedidosCancelados').select().get();
    return new Set(resposta.docs.map((d) => d.id));
  }

  async canceladosEntre(codigos: string[]): Promise<Set<string>> {
    const unicos = [...new Set(codigos.filter(podeSerIdDeDocumento))];
    const fatias: string[][] = [];
    for (let i = 0; i < unicos.length; i += 30) fatias.push(unicos.slice(i, i + 30));
    const respostas = await Promise.all(
      fatias.map((fatia) =>
        this.db.collection('pedidosCancelados').where(FieldPath.documentId(), 'in', fatia).select().get(),
      ),
    );
    return new Set(respostas.flatMap((r) => r.docs.map((d) => d.id)));
  }

  async registrarCancelados(registros: Array<{ id: string; dados: PedidoCancelado }>): Promise<void> {
    if (registros.length === 0) return;
    await gravarTudoOuFalhar(this.db, (escritor) =>
      registros.map((r) => escritor.set(this.db.collection('pedidosCancelados').doc(r.id), { ...r.dados })),
    );
  }

  async gravarRevendedoras(registros: Array<{ id: string; dados: Revendedora }>): Promise<void> {
    if (registros.length === 0) return;
    await gravarTudoOuFalhar(this.db, (escritor) =>
      registros.map((r) => escritor.set(this.db.collection('revendedoras').doc(r.id), { ...r.dados })),
    );
  }

  async revendedorasPorChaves(chaves: string[]): Promise<Array<{ id: string } & Revendedora>> {
    const unicas = [...new Set(chaves)];
    const achadas: Array<{ id: string } & Revendedora> = [];
    // `in` aceita 30 valores por consulta: um romaneio tem ~11 nomes, então
    // isto é 1 consulta por folha — e não a leitura das 40 mil revendedoras.
    for (let i = 0; i < unicas.length; i += 30) {
      const r = await this.db.collection('revendedoras').where('chave', 'in', unicas.slice(i, i + 30)).get();
      achadas.push(...r.docs.map((d) => ({ ...(d.data() as Revendedora), id: d.id })));
    }
    return achadas;
  }

  async anotarRomaneio(registros: Array<{ id: string; romaneio: string }>): Promise<void> {
    // `update` só do campo; pedido apagado no meio (NOT_FOUND, código 5) é
    // pulado — não derruba a importação por causa de uma anotação.
    await Promise.all(
      registros.map(({ id, romaneio }) =>
        this.pedidos
          .doc(id)
          .update({ romaneio })
          .catch((e: { code?: number }) => {
            if (e?.code !== 5) throw e;
          }),
      ),
    );
  }

  async revendedorasComecandoCom(prefixo: string, limite: number): Promise<Array<{ id: string } & Revendedora>> {
    // Mesma faixa de `revendedorasComNome`, sem o "|": "MARIA JOSE" acha
    // "MARIA JOSE|…", "MARIA JOSE DA SILVA|…" e "MARIA JOSEFA|…".
    const r = await this.db
      .collection('revendedoras')
      .where('chave', '>=', prefixo)
      .where('chave', '<', `${prefixo}~`)
      .limit(limite)
      .get();
    return r.docs.map((d) => ({ ...(d.data() as Revendedora), id: d.id }));
  }

  async contarRevendedoras(): Promise<number> {
    return (await this.db.collection('revendedoras').count().get()).data().count;
  }

  async revendedorasComNome(nome: string, limite: number): Promise<Array<{ id: string } & Revendedora>> {
    // A chave é "NOME|CIDADE" e a cidade só tem A–Z e 0–9: a faixa
    // ["NOME|", "NOME|~") (o '~' vem depois de todos eles) pega o nome em todas as
    // cidades com o índice automático do campo, sem varrer a base.
    const r = await this.db
      .collection('revendedoras')
      .where('chave', '>=', `${nome}|`)
      .where('chave', '<', `${nome}|~`)
      .limit(limite)
      .get();
    return r.docs.map((d) => ({ ...(d.data() as Revendedora), id: d.id }));
  }

  async revendedorasPorIds(ids: string[]): Promise<Array<{ id: string } & Revendedora>> {
    if (ids.length === 0) return [];
    const docs = await this.db.getAll(...ids.map((id) => this.db.collection('revendedoras').doc(id)));
    return docs.filter((d) => d.exists).map((d) => ({ ...(d.data() as Revendedora), id: d.id }));
  }

  async pedidosPorIds(ids: string[]): Promise<Array<{ id: string } & Pedido>> {
    if (ids.length === 0) return [];
    const docs = await this.db.getAll(...ids.map((id) => this.pedidos.doc(id)));
    return docs
      .filter((d) => d.exists)
      .map((d) => ({ ...(d.data() as Pedido), id: d.id }));
  }

  async clientesComEntregaPendente(): Promise<Set<string>> {
    // `select` traz só o campo que interessa: a cota conta por documento, mas a
    // rede não precisa carregar o pedido inteiro.
    const resposta = await this.pedidos
      .where('status', '==', 'pendente_de_mapeamento')
      .select('clienteId')
      .get();
    return new Set(resposta.docs.map((d) => (d.data() as { clienteId: string }).clienteId));
  }

  async posicoesDasRotas(rotaIds: string[]): Promise<Record<string, PosicaoMotorista>> {
    if (rotaIds.length === 0) return {};
    const docs = await this.db.getAll(
      ...rotaIds.map((id) => this.db.collection('posicoes').doc(id)),
    );
    const saida: Record<string, PosicaoMotorista> = {};
    for (const d of docs) if (d.exists) saida[d.id] = d.data() as PosicaoMotorista;
    return saida;
  }

  /** `select()` sem campos traz só os IDs: descobrir quais rotas estão na rua
   * não precisa carregar o array de paradas de cada uma. */
  async idsDeRotasEmExecucao(): Promise<string[]> {
    const resposta = await this.db
      .collection('rotas')
      .where('status', '==', 'em_execucao')
      .select()
      .get();
    return resposta.docs.map((d) => d.id);
  }

  async rotasAbertas(): Promise<Array<{ id: string } & Rota>> {
    const resposta = await this.db
      .collection('rotas')
      .where('status', 'in', ['publicada', 'em_execucao'])
      .get();
    return resposta.docs.map((d) => ({ ...(d.data() as Rota), id: d.id }));
  }

  async rotasDesde(desde: string): Promise<Array<{ id: string } & Rota>> {
    const resposta = await this.db.collection('rotas').where('data', '>=', desde).get();
    return resposta.docs.map((d) => ({ ...(d.data() as Rota), id: d.id }));
  }

  async apagarPosicao(rotaId: string): Promise<void> {
    await this.db.collection('posicoes').doc(rotaId).delete();
  }

  async listarPedidos(): Promise<Array<{ id: string } & Pedido>> {
    const resposta = await this.pedidos.orderBy('emitidoEm', 'desc').get();
    return resposta.docs.map((d) => ({ ...(d.data() as Pedido), id: d.id }));
  }

  async obterCds(): Promise<Record<string, CentroDistribuicao>> {
    const doc = await this.db.collection('config').doc('cds').get();
    return (doc.data() as Record<string, CentroDistribuicao>) ?? {};
  }

  async obterConfig(): Promise<ConfigGeral> {
    const doc = await this.db.collection('config').doc('geral').get();
    return (doc.data() as ConfigGeral) ?? {};
  }

  async listarUsuarios(): Promise<Array<{ id: string } & Usuario>> {
    const resposta = await this.db.collection('usuarios').get();
    return resposta.docs.map((d) => ({ id: d.id, ...(d.data() as Usuario) }));
  }

  async salvarRota(rotaId: string, rota: Rota): Promise<void> {
    await this.db.collection('rotas').doc(rotaId).set(rota);
  }

  async publicarRotaAtomica(
    rotaId: string,
    rota: Rota,
    statusLido: Record<string, StatusPedido>,
  ): Promise<ConflitoPublicacao | null> {
    const ids = Object.keys(statusLido);
    return this.transacao(async (t) => {
      const docs = ids.length > 0 ? await t.getAll(...ids.map((id) => this.pedidos.doc(id))) : [];
      for (const doc of docs) {
        const atual = doc.exists ? (doc.data() as Pedido) : null;
        if (!atual || atual.status !== statusLido[doc.id]) {
          return { pedidoId: doc.id, status: atual?.status ?? null, rotaId: atual?.rotaId ?? null };
        }
      }
      t.set(this.db.collection('rotas').doc(rotaId), rota);
      for (const id of ids) t.update(this.pedidos.doc(id), { status: 'em_rota', rotaId });
      // Junto da rota, não depois: sem isto o app do motorista não lê os
      // clientes da rota (rules), e uma falha entre as duas escritas deixaria a
      // rota no ar sem endereço nem dossiê no celular.
      for (const clienteId of clientesDaRota(rota)) {
        t.set(this.clientes.doc(clienteId), { visivelPara: { [rota.motoristaId]: true } }, { merge: true });
      }
      return null;
    });
  }

  async transacaoNaRota<T>(
    rotaId: string,
    fn: (rota: Rota, ler: LeituraTransacao) => Promise<EscritaTransacao<T>>,
  ): Promise<{ resultado: T } | null> {
    const ref = this.db.collection('rotas').doc(rotaId);
    return this.transacao(async (t) => {
      const doc = await t.get(ref);
      if (!doc.exists) return null;
      // Toda leitura acontece dentro de `fn`, antes de qualquer escrita — a
      // ordem que a transação do Firestore exige.
      const escrita = await fn(doc.data() as Rota, {
        pedido: async (id) => {
          const d = await t.get(this.pedidos.doc(id));
          return d.exists ? (d.data() as Pedido) : null;
        },
        cliente: async (id) => {
          const d = await t.get(this.clientes.doc(id));
          return d.exists ? (d.data() as Cliente) : null;
        },
      });
      if (escrita.gravar) {
        if (escrita.rota) t.set(ref, comVersaoDoPainel(doc.data() as Rota, escrita.rota));
        else t.delete(ref);
        for (const [id, campos] of Object.entries(escrita.pedidos)) {
          t.update(this.pedidos.doc(id), campos);
        }
        for (const id of escrita.apagarPedidos ?? []) t.delete(this.pedidos.doc(id));
      }
      return { resultado: escrita.resultado };
    });
  }

  async obterRota(rotaId: string): Promise<({ id: string } & Rota) | null> {
    const doc = await this.db.collection('rotas').doc(rotaId).get();
    return doc.exists ? { id: doc.id, ...(doc.data() as Rota) } : null;
  }

  async apagarRota(rotaId: string): Promise<void> {
    await this.db.collection('rotas').doc(rotaId).delete();
  }

  async listarRotas(): Promise<Array<{ id: string } & Rota>> {
    const resposta = await this.db.collection('rotas').orderBy('publicadaEm', 'desc').get();
    return resposta.docs.map((d) => ({ id: d.id, ...(d.data() as Rota) }));
  }

  async atualizarCliente(clienteId: string, campos: Partial<Cliente>): Promise<void> {
    await this.clientes.doc(clienteId).update(campos);
  }

  async salvarTrilhaBruta(id: string, bruta: TrilhaBruta): Promise<void> {
    await this.db.collection('trilhasBrutas').doc(id).set(bruta);
  }

  async listarTrilhasBrutasPendentes(): Promise<Array<{ id: string } & TrilhaBruta>> {
    const resposta = await this.db
      .collection('trilhasBrutas')
      .where('status', '==', 'pendente')
      .get();
    return resposta.docs.map((d) => ({ id: d.id, ...(d.data() as TrilhaBruta) }));
  }

  async atualizarTrilhaBruta(id: string, campos: Partial<TrilhaBruta>): Promise<void> {
    await this.db.collection('trilhasBrutas').doc(id).update(campos);
  }

  async salvarTrilha(trilhaId: string, trilha: Trilha): Promise<void> {
    await this.db.collection('trilhas').doc(trilhaId).set(trilha);
  }

  async atualizarTrilha(trilhaId: string, campos: Partial<Trilha>): Promise<void> {
    await this.db.collection('trilhas').doc(trilhaId).update(campos);
  }

  async obterTrilhaAtiva(clienteId: string): Promise<({ id: string } & Trilha) | null> {
    // Duas igualdades: atendida pelos índices automáticos de campo único.
    const resposta = await this.db
      .collection('trilhas')
      .where('clienteId', '==', clienteId)
      .where('ativa', '==', true)
      .limit(1)
      .get();
    const doc = resposta.docs[0];
    return doc ? { id: doc.id, ...(doc.data() as Trilha) } : null;
  }

  async listarTrilhas(): Promise<Array<{ id: string } & Trilha>> {
    const resposta = await this.db.collection('trilhas').get();
    return resposta.docs.map((d) => ({ id: d.id, ...(d.data() as Trilha) }));
  }

  async listarEntregas(): Promise<Entrega[]> {
    const resposta = await this.db.collection('entregas').get();
    return resposta.docs.map((d) => d.data() as Entrega);
  }

  async listarEntregasDaRota(rotaId: string): Promise<Entrega[]> {
    const resposta = await this.db.collection('entregas').where('rotaId', '==', rotaId).get();
    return resposta.docs.map((d) => d.data() as Entrega);
  }

  async contarEntregasDaRota(rotaId: string): Promise<number> {
    const r = await this.db.collection('entregas').where('rotaId', '==', rotaId).count().get();
    return r.data().count;
  }

  async aplicarProcessamentoDeTrilha(dados: {
    trilhaAnteriorId: string | null;
    trilhaId: string;
    trilha: Trilha;
    clienteId: string;
    trilhaBrutaId: string;
    brutaCampos: Partial<TrilhaBruta>;
  }): Promise<void> {
    const lote = this.db.batch();
    if (dados.trilhaAnteriorId) {
      lote.update(this.db.collection('trilhas').doc(dados.trilhaAnteriorId), { ativa: false });
    }
    lote.set(this.db.collection('trilhas').doc(dados.trilhaId), dados.trilha);
    lote.update(this.clientes.doc(dados.clienteId), { trilhaAtivaId: dados.trilhaId });
    lote.update(this.db.collection('trilhasBrutas').doc(dados.trilhaBrutaId), dados.brutaCampos);
    await lote.commit();
  }
}
