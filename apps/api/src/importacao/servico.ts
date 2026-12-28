import {
  aguardandoEscolhaDeModo,
  chaveDeEndereco,
  ehEnderecoRural,
  enderecosDivergem,
  statusForaDeRota,
  sugerirModoEntrega,
  temCarga,
  validarGeoPonto,
  dentroDeAlagoas,
  type Cliente,
  type EnderecoFiscal,
  type GeoPonto,
  type Pedido,
  type RelatorioImportacao,
  type StatusPedido,
} from '@rota/shared';
import { parseNfe, type NotaImportada } from '../nfe/parser.js';
import type { Repositorio } from '../db/repositorio.js';
import { MOTIVO_SEM_CD } from './servico-planilha.js';
import type { Geocodificador } from '../geocodificacao/google.js';
import { buscarPonto } from '../geocodificacao/desfecho.js';
import { enderecoEhMaisNovo } from './endereco-mais-novo.js';

/**
 * Fluxo 1 — Importação do dia (seção 3): valida cada XML, deduplica pela chave
 * de acesso, cria/atualiza o cliente e registra o pedido. Reimportar o mesmo
 * arquivo é inócuo (RF-01).
 */

export interface ArquivoXml {
  nome: string;
  conteudo: string;
}

export type { RelatorioImportacao };

export async function importarXmls(
  // Aceita iterável assíncrono para permitir streaming: o handler HTTP lê e
  // parseia um arquivo por vez, sem bufferizar a remessa inteira em memória.
  arquivos: AsyncIterable<ArquivoXml> | Iterable<ArquivoXml>,
  repo: Repositorio,
  geocodificador: Geocodificador | null = null,
  /** Conta de um CD só: a nota do outro é ignorada e contada (`foraDoCd`). */
  cdPermitido: string | null = null,
): Promise<RelatorioImportacao> {
  const relatorio: RelatorioImportacao = {
    total: 0,
    importados: 0,
    duplicados: 0,
    rejeitados: [],
    prontosParaRota: 0,
    pendentesDeMapeamento: 0,
    pendentesDeDecisao: 0,
    retiradaAConfirmar: 0,
    geocodificados: 0,
    aproximados: 0,
    alertas: [],
    porCd: {},
    semCarga: 0,
  };

  // Índice CNPJ → cdId, montado uma vez para a remessa toda (seção 8.5). O
  // emitente da nota é a filial que a emitiu; é ele que diz de qual CD o
  // pedido sai, sem ninguém digitar nada.
  const cds = await repo.obterCds();
  const cdPorCnpj = new Map(
    Object.entries(cds)
      .filter(([, cd]) => cd.cnpj)
      .map(([id, cd]) => [String(cd.cnpj).replace(/\D/g, ''), id]),
  );

  /**
   * Uma remessa e dezenas de notas, e cada nota faz 4 idas ao Firestore
   * (dedupe, ler cliente, gravar cliente, gravar pedido). MEDIDO: 108 ms por
   * ida em fila contra 13 ms quando varias vao juntas - 8,6x, porque o custo e
   * LATENCIA, nao trabalho. Sequencial, 100 notas levavam ~43 s, com o parser
   * respondendo por 0,2 s disso. O gargalo era espera pura.
   *
   * Entao as notas correm em LOTES CONCORRENTES. Duas travas fazem isso ser
   * seguro, e nenhuma e opcional:
   *
   * 1. `porCliente` serializa tudo que toca o MESMO cliente. Sem ela, duas
   *    notas dele veriam "nao existe" ao mesmo tempo e ambas fariam o `set`
   *    completo - uma apagando o trabalho da outra - e ambas geocodificariam o
   *    mesmo endereco, que e dinheiro gasto duas vezes na Google.
   * 2. `chavesVistas` cobre o mesmo arquivo repetido DENTRO da remessa: o
   *    dedupe por `obterPedido` so enxerga o que ja esta gravado.
   *
   * A ordem do relatorio continua sendo a dos ARQUIVOS: contadores somam em
   * qualquer ordem, mas rejeitados e alertas sao mesclados na sequencia de
   * entrada - o operador le a lista na ordem em que soltou os arquivos.
   */
  const filaPorCliente = new Map<string, Promise<unknown>>();
  function porCliente<T>(clienteId: string, tarefa: () => Promise<T>): Promise<T> {
    const anterior = filaPorCliente.get(clienteId) ?? Promise.resolve();
    const proxima = anterior.then(tarefa, tarefa);
    // A fila guarda a versao que NAO rejeita: uma nota com erro nao pode travar
    // as notas seguintes do mesmo cliente.
    filaPorCliente.set(
      clienteId,
      proxima.then(
        () => undefined,
        () => undefined,
      ),
    );
    return proxima;
  }
  const chavesVistas = new Set<string>();
  /** Nº do pedido das notas desta remessa — duas notas do mesmo pedido. */
  const numerosVistos = new Set<string>();
  const cancelados = await repo.idsDeCancelados();

  for await (const lote of emLotes(arquivos, CONCORRENCIA)) {
    const resultados = await Promise.all(
      lote.map((arquivo) =>
        processarArquivo(arquivo, {
          repo,
          geocodificador,
          relatorio,
          cdPorCnpj,
          cdPermitido,
          porCliente,
          chavesVistas,
          numerosVistos,
          cancelados,
        }),
      ),
    );
    for (const r of resultados) {
      if (r.rejeitado) relatorio.rejeitados.push(r.rejeitado);
      for (const a of r.alertas) relatorio.alertas.push(a);
    }
  }

  // Retirada é VOLUME (metade das notas do dia): o aviso é um resumo, não uma
  // linha por nota — senão sessenta linhas iguais afogam o alerta raro que
  // realmente pede leitura. A contagem detalhada já está na métrica própria.
  if ((relatorio.retiradaAConfirmar ?? 0) > 0) {
    relatorio.alertas.push({
      clienteId: '',
      nome: 'Retirada no balcão',
      mensagem: `${relatorio.retiradaAConfirmar} nota(s) com cara de retirada — confirme na aba Decisões antes de montar a rota.`,
    });
  }

  return relatorio;
}


/**
 * Quantas notas correm juntas. A conta que importa e latencia: com ~108 ms por
 * ida ao banco e 4 idas por nota, 20 em paralelo tiram uma remessa de 100 notas
 * de ~43 s para poucos segundos. Nao e numero para maximizar - passar disso so
 * empilha requisicao numa instancia pequena e aproxima o limite de taxa da
 * geocodificacao.
 *
 * 8, e nao 20: cada arvore parseada vive ate o fim da nota, e 20 notas forjadas
 * de 5 MB subiam ~1 GB numa instancia de 512 MB (medido). A planilha e o
 * caminho do dia a dia; no XML, 8 em paralelo ainda tiram o grosso da espera.
 */
const CONCORRENCIA = 8;

/** Agrupa o iteravel de entrada (que pode ser stream) em lotes de `tamanho`. */
export async function* emLotes<T>(
  itens: AsyncIterable<T> | Iterable<T>,
  tamanho: number,
): AsyncGenerator<T[]> {
  let lote: T[] = [];
  for await (const item of itens) {
    lote.push(item);
    if (lote.length >= tamanho) {
      yield lote;
      lote = [];
    }
  }
  if (lote.length > 0) yield lote;
}

interface ResultadoArquivo {
  alertas: RelatorioImportacao['alertas'];
  rejeitado?: { arquivo: string; motivo: string };
}

/**
 * Uma nota, do XML ao pedido gravado. O corpo e o mesmo de quando o laco era
 * sequencial; mudou quem chama e as travas de concorrencia.
 */
async function processarArquivo(
  arquivo: ArquivoXml,
  ctx: {
    repo: Repositorio;
    geocodificador: Geocodificador | null;
    relatorio: RelatorioImportacao;
    cdPorCnpj: Map<string, string>;
    cdPermitido: string | null;
    porCliente: <T>(clienteId: string, tarefa: () => Promise<T>) => Promise<T>;
    chavesVistas: Set<string>;
    numerosVistos: Set<string>;
    cancelados: Set<string>;
  },
): Promise<ResultadoArquivo> {
  const { repo, geocodificador, relatorio, cdPorCnpj, porCliente, chavesVistas, numerosVistos, cancelados } = ctx;
  const alertas: RelatorioImportacao['alertas'] = [];
  relatorio.total += 1;
  const resultado = await parseNfe(arquivo.conteudo);
  if (!resultado.ok) {
    return { alertas, rejeitado: { arquivo: arquivo.nome, motivo: resultado.motivo } };
  }
  const nota = resultado.nota;
  const cdId = nota.emitenteCnpj ? (cdPorCnpj.get(nota.emitenteCnpj) ?? null) : null;
  // Antes de tudo: adiante a nota já grava endereço no cliente e paga busca.
  if (ctx.cdPermitido && cdId !== ctx.cdPermitido) {
    if (cdId) {
      relatorio.foraDoCd = (relatorio.foraDoCd ?? 0) + 1;
      return { alertas };
    }
    return { alertas, rejeitado: { arquivo: arquivo.nome, motivo: MOTIVO_SEM_CD } };
  }

  // Dedupe estrutural: chave de acesso é o ID do pedido (seção 7.2). O Set cobre
  // o mesmo arquivo repetido DENTRO da remessa, que ainda não está gravado e
  // portanto é invisível para o `obterPedido`.
  //
  // A chave é RESERVADA antes do `await`: marcada só depois da ida ao banco,
  // as 8 notas do lote passavam todas pela conferência antes de qualquer uma
  // marcar — no Firestore (~100 ms por ida) duas cópias entravam juntas. O
  // fake em memória responde na mesma volta do laço e escondia isso dos testes.
  if (chavesVistas.has(nota.chaveAcesso)) {
    relatorio.duplicados += 1;
    return { alertas };
  }
  chavesVistas.add(nota.chaveAcesso);
  if (await repo.obterPedido(nota.chaveAcesso)) {
    relatorio.duplicados += 1;
    return { alertas };
  }

  // O MESMO pedido já entrou pela planilha (id = CodigoPedido = `numeroPedido`
  // do XML; 297 de 297 pares batem) ou foi cancelado no ERP. Soltar o XML e a
  // planilha do mesmo ciclo duplicava tudo — e os "entregues no ERP" e os
  // cancelados voltavam prontos para a rota, com 1372 buscas pagas de brinde.
  // Só dígitos: o número vira caminho de documento no `obterPedido`.
  const numero = nota.numeroPedido && /^\d{1,20}$/.test(nota.numeroPedido) ? nota.numeroPedido : null;
  if (numero) {
    if (cancelados.has(numero)) {
      relatorio.canceladas = (relatorio.canceladas ?? 0) + 1;
      return { alertas };
    }
    // Reservado antes do `await`, pela mesma razão da chave: duas notas do
    // MESMO pedido no mesmo lote viravam dois pedidos — duas paradas para uma
    // entrega, e o cancelamento pela planilha apagava só uma delas.
    if (numerosVistos.has(numero)) {
      relatorio.duplicados += 1;
      return { alertas };
    }
    numerosVistos.add(numero);
    if (await repo.obterPedido(numero)) {
      relatorio.duplicados += 1;
      return { alertas };
    }
  }

  // Tudo que toca o CLIENTE vai na fila dele: cadastro e classificação são
  // leitura → decisão → escrita, e duas notas do mesmo cliente em paralelo
  // atropelariam uma à outra (e pagariam a geocodificação duas vezes).
  const { cliente, enderecoAnterior, revisaoNova, status: statusInicial } = await porCliente(
    nota.destinatario.clienteId,
    async () => {
      const upsert = await upsertCliente(nota, repo);
      const classificado = await classificarDestino(
        nota.destinatario.clienteId,
        upsert.cliente,
        repo,
        geocodificador,
        relatorio,
      );
      return { ...upsert, status: classificado };
    },
  );
  let status = statusInicial;

  // Mudança de endereço do cadastro (seção 8.3): a nota trouxe endereço fiscal
  // diferente daquele para o qual o ponto atual foi estabelecido. Roteirizar no
  // ponto velho levaria o motorista ao lugar errado (e, no rural, a trilha
  // aprendida reforçaria o engano), então o pedido espera a confirmação do
  // Admin Estoque. O pin NÃO é descartado aqui: quem decide é quem conhece.
  if (enderecoAnterior) {
    status = 'pendente_de_decisao';
    // Um alerta por cliente, não por nota: uma remessa com 5 notas dele faz a
    // mesma pergunta uma vez.
    if (revisaoNova) {
      alertas.push({
        clienteId: nota.destinatario.clienteId,
        nome: nota.destinatario.nome,
        mensagem:
          'Endereço do cadastro mudou — confirme na aba Decisões se o ponto atual ainda vale.',
      });
    }
  }

  // Entrega em local diverso (seção 8.4): a nota traz endereço de entrega
  // diferente do fiscal. Geocodifica o candidato e deixa o pedido AGUARDANDO a
  // escolha do Admin Estoque — nunca roteiriza no palpite. O cadastro do cliente
  // segue com o endereço fiscal; o override mora no pedido.
  let enderecoEntrega: EnderecoFiscal | undefined;
  let coordenadaEntrega: GeoPonto | null | undefined;
  if (nota.enderecoEntrega) {
    enderecoEntrega = nota.enderecoEntrega;
    coordenadaEntrega = await geocodificarEntrega(nota.enderecoEntrega, geocodificador);
    status = 'pendente_de_decisao';
    alertas.push({
      clienteId: nota.destinatario.clienteId,
      nome: nota.destinatario.nome,
      mensagem:
        'Nota com endereço de entrega diferente do fiscal — escolha qual usar na aba Decisões.',
    });
  }

  // Retirada no balcão (ver retirada.ts): metade das notas nunca entra no
  // caminhão. O `modFrete` sugere, mas quem decide é o Admin Estoque — importar já
  // classificando esconderia o erro, porque um pedido que devia sair
  // simplesmente não sairia e ninguém saberia por quê. Só pergunta quando a
  // sugestão é RETIRADA: `modFrete='1'` não tem dúvida (nenhuma das 1686 notas
  // desse grupo na base real sequer se parece com retirada).
  // SEM alerta por nota, de propósito: retirada é metade de uma importação
  // típica (~60 notas/dia), e uma linha por nota afogaria os alertas raros que
  // pedem leitura (mudança de cadastro, entrega divergente). O aviso é UM
  // resumo por importação, montado no fim de importarXmls.
  const sugestao = sugerirModoEntrega(nota.modFrete);
  if (sugestao === 'retirada') {
    status = 'pendente_de_decisao';
    relatorio.retiradaAConfirmar = (relatorio.retiradaAConfirmar ?? 0) + 1;
  }

  relatorio.porCd[cdId ?? '—'] = (relatorio.porCd[cdId ?? '—'] ?? 0) + 1;
  // Peso zerado só importa para quem VAI NO CAMINHÃO. O que parecia defeito do
  // ERP ("um terço das notas sem volume/peso") revelou-se a assinatura da
  // retirada no balcão: qVol=0 ⟺ modFrete=9 nas 3507 notas reais, e o ERP
  // confirmou (ciclo 11, 2019/2019) — ele não embala o que ninguém carrega.
  // Contar retirada aqui dobraria o mesmo fato em duas métricas e mandaria o
  // Admin Estoque cobrar do emissor um "conserto" que não existe.
  if (sugestao !== 'retirada' && !temCarga(nota.volumes, nota.pesoBrutoKg)) {
    relatorio.semCarga += 1;
  }

  if (status === 'pronto_para_rota') relatorio.prontosParaRota += 1;
  else if (status === 'pendente_de_decisao') relatorio.pendentesDeDecisao += 1;
  else relatorio.pendentesDeMapeamento += 1;

  const pedido: Pedido = {
    numeroNota: nota.numeroNota,
    serie: nota.serie,
    numeroPedido: nota.numeroPedido,
    lote: nota.lote,
    clienteId: nota.destinatario.clienteId,
    emitidoEm: nota.emitidoEm,
    itens: nota.itens,
    valorTotal: nota.valorTotal,
    volumes: nota.volumes,
    pesoBrutoKg: nota.pesoBrutoKg,
    status,
    rotaId: null,
    xmlStoragePath: null,
    // Só carrega os campos de entrega quando há divergência — pedido normal
    // fica idêntico ao de antes do recurso (sem chaves indefinidas no doc).
    ...(enderecoEntrega ? { enderecoEntrega, coordenadaEntrega } : {}),
    ...(enderecoAnterior ? { enderecoAnterior } : {}),
    ...(nota.modFrete ? { modFrete: nota.modFrete } : {}),
    cdId,
  };
  await repo.salvarPedido(nota.chaveAcesso, pedido);
  relatorio.importados += 1;
  return { alertas };
}

/**
 * Seção 9 — classificação de destino na importação. Geocodifica TODO destino
 * ainda sem coordenada (inclusive rural) e classifica pela precisão:
 * 1. cliente já com coordenada → pronto_para_rota;
 * 2. resultado PRECISO no município → coordenada exata, `geocodificado`, pronto;
 * 3. resultado APROXIMADO no município certo (rural / nível cidade) → serve de
 *    ponto de partida: coordenada grosseira, `aproximado`, pronto_para_rota — o
 *    motorista experiente entrega e o app aprende a trilha na 1ª viagem;
 * 4. sem resultado, fora do município, ou sem geocodificador → pendente_de_mapeamento.
 *
 * `relatorio` é nulo quando a chamada não vem de uma importação (reclassificação
 * depois de o Admin Estoque descartar um ponto vencido) — não há o que contabilizar.
 */
export async function classificarDestino(
  clienteId: string,
  cliente: Cliente,
  repo: Repositorio,
  geocodificador: Geocodificador | null,
  relatorio: RelatorioImportacao | null,
): Promise<StatusPedido> {
  if (cliente.coordenada) return 'pronto_para_rota';
  if (!geocodificador) return 'pendente_de_mapeamento';

  // A mesma marca da localização em lotes: este endereço já foi buscado e a
  // Google DEFINITIVAMENTE não achou. Sem ela, cada nota da mesma revendedora
  // rural pagava de novo pela mesma busca (cinco notas, cinco buscas).
  const chave = chaveDeEndereco(cliente.enderecoFiscal);
  if (cliente.buscaSemResultado?.chave === chave) return 'pendente_de_mapeamento';

  const desfecho = await buscarPonto(geocodificador, cliente.enderecoFiscal, cliente.pontoDescartado);
  // Erro passageiro: a nota entra pendente e NADA se grava — a próxima nota,
  // ou o "Localizar endereços", tenta de novo.
  if (desfecho.tipo === 'falha') return 'pendente_de_mapeamento';
  if (desfecho.tipo === 'sem-resultado') {
    await repo.atualizarCliente(clienteId, { buscaSemResultado: { chave, em: new Date().toISOString() } });
    return 'pendente_de_mapeamento';
  }

  // Update por CAMPO, não `set` do documento inteiro: entre a leitura do
  // cliente e esta escrita houve uma ida à Google, e um motorista em campo
  // pode ter gravado pin, foto ou observações nesse intervalo — reescrever o
  // doc com a cópia lida antes apagaria esse trabalho em silêncio.
  //
  // Aproximado no município certo: despachável com ponto grosseiro, mas
  // marcado como `aproximado` — o motorista mapeia em campo na 1ª entrega.
  await repo.atualizarCliente(clienteId, {
    coordenada: desfecho.coordenada,
    statusMapeamento: desfecho.precisa ? 'geocodificado' : 'aproximado',
    buscaSemResultado: null,
  });
  if (relatorio) {
    if (desfecho.precisa) relatorio.geocodificados += 1;
    else relatorio.aproximados += 1;
  }
  return 'pronto_para_rota';
}

/**
 * Geocodifica o endereço de ENTREGA divergente (candidato B da decisão, seção
 * 8.4). Mesma disciplina da seção 9: pula rural e aceita só resultado preciso —
 * o que não resolver, o Admin Estoque posiciona no mapa da tela de decisão.
 */
async function geocodificarEntrega(
  endereco: EnderecoFiscal,
  geocodificador: Geocodificador | null,
): Promise<GeoPonto | null> {
  if (!geocodificador || ehEnderecoRural(endereco)) return null;
  const resultado = await geocodificador.geocodificar(endereco).catch(() => null);
  return resultado?.precisa ? resultado.coordenada : null;
}

interface ResultadoUpsert {
  cliente: Cliente;
  /**
   * Endereço fiscal para o qual o ponto atual foi estabelecido — presente
   * enquanto a revisão do ponto estiver aberta (mudança relevante de endereço
   * num cliente que já tinha ponto). É o gatilho da decisão da seção 8.3;
   * ausente significa "nada a questionar".
   */
  enderecoAnterior?: EnderecoFiscal;
  /** A revisão começou NESTA nota — só então vale alertar (uma vez por remessa). */
  revisaoNova: boolean;
}

/**
 * Seção 8.3: a nota é mais recente que o cadastro — atualiza contato e endereço
 * fiscal, preservando coordenada, statusMapeamento e trilhas.
 */
export async function upsertCliente(nota: NotaImportada, repo: Repositorio): Promise<ResultadoUpsert> {
  const { clienteId } = nota.destinatario;
  const existente = await repo.obterCliente(clienteId);

  if (!existente) {
    const novo: Cliente = {
      nome: nota.destinatario.nome,
      documentoMascarado: nota.destinatario.documentoMascarado,
      telefone: nota.destinatario.telefone,
      email: nota.destinatario.email,
      enderecoFiscal: nota.destinatario.enderecoFiscal,
      coordenada: null,
      statusMapeamento: 'nao_mapeado',
      trilhaAtivaId: null,
      mapeadoPor: null,
      mapeadoEm: null,
      fotoReferenciaPath: null,
      observacoes: '',
      enderecoEmRevisao: null,
      enderecoDe: nota.emitidoEm || null,
    };
    await repo.salvarCliente(clienteId, novo);
    return { cliente: novo, revisaoNova: false };
  }

  // Só a nota MAIS NOVA mexe no endereço (a mesma regra da planilha). Sem
  // isto, a nota de março importada depois da de abril devolvia o cadastro
  // para a rua antiga, com a revisão aberta "de RUA VELHA" — antes e depois
  // iguais na aba Decisões, o Admin mantinha o ponto e o pedido de abril saía
  // para a porta errada.
  const maisNova = enderecoEhMaisNovo(nota.emitidoEm, existente.enderecoDe);

  // `enderecosDivergem` compara os campos que mudam o LUGAR (logradouro, número,
  // bairro, município, UF, CEP) já normalizados — diferença só de formatação ou
  // de complemento não vira decisão para o Admin Estoque resolver à toa.
  // Sem coordenada não há ponto velho para questionar: a classificação vai
  // geocodificar o endereço novo normalmente, que é o comportamento certo.
  const mudouDeLugar =
    maisNova &&
    existente.coordenada !== null &&
    enderecosDivergem(existente.enderecoFiscal, nota.destinatario.enderecoFiscal);

  // Uma revisão já aberta prevalece: o ponto pertence ao endereço da PRIMEIRA
  // divergência, e mudanças encadeadas antes da decisão não podem reescrever
  // essa referência (senão o "antes" que o Admin Estoque vê seria o intermediário).
  const revisaoAberta = existente.enderecoEmRevisao ?? null;
  const enderecoEmRevisao = revisaoAberta ?? (mudouDeLugar ? existente.enderecoFiscal : null);

  // Só os campos que a nota traz — `set` do doc inteiro reescreveria pin, foto e
  // observações com a cópia lida acima, apagando o que o campo tivesse gravado
  // no intervalo (a importação roda com motoristas na rua).
  const campos: Partial<Cliente> = {
    nome: nota.destinatario.nome,
    email: nota.destinatario.email ?? existente.email,
    enderecoEmRevisao,
  };
  if (maisNova) {
    campos.enderecoFiscal = nota.destinatario.enderecoFiscal;
    if (nota.emitidoEm) campos.enderecoDe = nota.emitidoEm;
  }
  // Telefone: só PREENCHE quem não tem, e nunca o que o Admin APAGOU — a mesma
  // regra da planilha. Por cima, cada nota devolvia o número errado que ele
  // tinha tirado (ou trocava de volta o que ele corrigiu), e o aviso e o recibo
  // iam para a pessoa errada.
  const telefone = nota.destinatario.telefone;
  if (telefone && !existente.telefone && !existente.telefoneApagado) campos.telefone = telefone;
  const atualizado: Cliente = { ...existente, ...campos };
  await repo.atualizarCliente(clienteId, campos);
  return enderecoEmRevisao
    ? { cliente: atualizado, enderecoAnterior: enderecoEmRevisao, revisaoNova: !revisaoAberta }
    : { cliente: atualizado, revisaoNova: false };
}

export type ResultadoDecisao =
  | { ok: true; status: StatusPedido }
  | { ok: false; status: number; erro: string };

/**
 * Resolve a ambiguidade de endereço (seção 8.4): o Admin Estoque escolhe entre o
 * endereço fiscal (do cliente) e o de entrega (da nota). A escolha vira override
 * no pedido — nunca toca o cadastro do cliente, que segue com o endereço fiscal
 * canônico. Sem coordenada no escolhido, o pedido cai em mapeamento.
 */
export async function decidirEnderecoEntrega(
  repo: Repositorio,
  pedidoId: string,
  escolha: 'fiscal' | 'entrega',
  coordenada?: GeoPonto | null,
): Promise<ResultadoDecisao> {
  if (escolha !== 'fiscal' && escolha !== 'entrega') {
    return { ok: false, status: 400, erro: 'Escolha inválida (fiscal ou entrega)' };
  }
  const pedido = await repo.obterPedido(pedidoId);
  if (!pedido) return { ok: false, status: 404, erro: 'Pedido não encontrado' };
  if (pedido.status !== 'pendente_de_decisao' || !pedido.enderecoEntrega) {
    return { ok: false, status: 409, erro: 'Pedido não está aguardando decisão de endereço' };
  }

  if (escolha === 'fiscal') {
    const cliente = await repo.obterCliente(pedido.clienteId);
    // Quando o cadastro TAMBÉM mudou de endereço (seção 8.3), escolher o fiscal
    // ainda deixa em aberto a pergunta do ponto antigo — o pedido continua em
    // decisão, agora só com ela. `usarEnderecoEntrega: false` registra que a
    // pergunta da entrega já foi respondida e tira este cartão da fila.
    //
    // "Em aberto" é a marca no CLIENTE, não o `enderecoAnterior` do pedido, que
    // fica no doc depois de respondida (como em decidirModoEntrega). Só pelo
    // pedido, a pergunta já respondida por outra nota do mesmo cliente voltava
    // à aba Decisões — e um "remapear" ali apagava pin, trilha, foto e
    // observações que o Admin tinha mantido.
    if (pedido.enderecoAnterior && cliente?.enderecoEmRevisao) {
      return gravarSeAindaNoStatus(repo, pedidoId, pedido, { ...pedido, usarEnderecoEntrega: false });
    }
    // Falta escolher entre rota e retirada nesta nota: promover agora soltaria
    // para o caminhão um pedido que ninguém confirmou que sai.
    if (aguardandoEscolhaDeModo(pedido)) {
      return gravarSeAindaNoStatus(repo, pedidoId, pedido, { ...pedido, usarEnderecoEntrega: false });
    }
    // `usarEnderecoEntrega: false` — o override acabou de ser recusado, então o
    // ponto só pode vir do cliente (statusForaDeRota com o pedido já decidido).
    const status = statusForaDeRota({ usarEnderecoEntrega: false }, Boolean(cliente?.coordenada));
    // Condicional em todos os ramos, como no decidirModoEntrega: o `set` cego
    // do doc lido antes recriava o pedido apagado no meio da decisão.
    return gravarSeAindaNoStatus(repo, pedidoId, pedido, { ...pedido, usarEnderecoEntrega: false, status });
  }

  // escolha === 'entrega': usa a coordenada ajustada no mapa; senão a que a
  // importação geocodificou. EXIGE um ponto — "entregar em local X" sem saber X
  // não roteiriza, e mapear o cliente depois não resolveria o override (o pedido
  // ficaria preso). Sem coordenada, o operador precisa posicionar o pin.
  const coord = validarGeoPonto(coordenada) ?? pedido.coordenadaEntrega ?? null;
  // O pin arrastado para longe ({0,0}, outro estado) deixava o pedido pronto e
  // ele entrava no grupo da cidade, com o OSRM de Alagoas sem rota até lá.
  if (coord && !dentroDeAlagoas(coord)) {
    return { ok: false, status: 400, erro: 'O pin do endereço de entrega está fora de Alagoas — confira no mapa' };
  }
  if (!coord) {
    return {
      ok: false,
      status: 400,
      erro: 'Posicione o pin do endereço de entrega no mapa antes de confirmar',
    };
  }
  // Mesmo cuidado do ramo 'fiscal': com a escolha de rota × retirada em aberto,
  // o pedido continua na fila de decisão mesmo já tendo endereço resolvido.
  const status: StatusPedido = aguardandoEscolhaDeModo(pedido)
    ? 'pendente_de_decisao'
    : 'pronto_para_rota';
  return gravarSeAindaNoStatus(repo, pedidoId, pedido, {
    ...pedido,
    usarEnderecoEntrega: true,
    coordenadaEntrega: coord,
    status,
  });
}

/**
 * Resolve a mudança de endereço do cadastro (seção 8.3): o cliente passou a ter
 * outro endereço fiscal e já tinha um ponto estabelecido para o anterior. Quem
 * conhece a operação decide se aquele ponto sobrevive à mudança.
 * - `manter`: era mudança de cadastro, não de lugar (ou o operador sabe que a
 *   entrega continua no mesmo ponto) — o pedido volta ao fluxo normal.
 * - `remapear`: o ponto morreu com o endereço antigo. Descarta coordenada,
 *   autoria e trilha ativa e reclassifica pelo endereço NOVO: se ele
 *   geocodificar, o pedido já sai despachável; se não (o caso rural), vai para
 *   mapeamento em campo, que é como um destino novo sempre entra.
 */
export async function decidirMudancaEndereco(
  repo: Repositorio,
  pedidoId: string,
  escolha: 'manter' | 'remapear',
  geocodificador: Geocodificador | null = null,
): Promise<ResultadoDecisao> {
  if (escolha !== 'manter' && escolha !== 'remapear') {
    return { ok: false, status: 400, erro: 'Escolha inválida (manter ou remapear)' };
  }
  const pedido = await repo.obterPedido(pedidoId);
  if (!pedido) return { ok: false, status: 404, erro: 'Pedido não encontrado' };
  if (pedido.status !== 'pendente_de_decisao' || !pedido.enderecoAnterior) {
    return {
      ok: false,
      status: 409,
      erro: 'Pedido não está aguardando decisão de mudança de endereço',
    };
  }
  // Com a pergunta da entrega ainda aberta, responder esta primeiro pularia
  // aquela: a rota sairia pelo cadastro sem o Admin Estoque ter escolhido.
  if (pedido.enderecoEntrega && pedido.usarEnderecoEntrega === undefined) {
    return {
      ok: false,
      status: 409,
      erro: 'Responda antes a decisão de endereço de entrega desta nota',
    };
  }
  const cliente = await repo.obterCliente(pedido.clienteId);
  if (!cliente) return { ok: false, status: 404, erro: 'Cliente não encontrado' };

  if (escolha === 'manter') {
    const status: StatusPedido = cliente.coordenada ? 'pronto_para_rota' : 'pendente_de_mapeamento';
    // O endereço que o motorista achou desatualizado foi corrigido no ERP — é
    // o caso normal de "manter" com local confirmado em campo: a pendência do
    // escritório está atendida, e a cliente sai da lista.
    await repo.atualizarCliente(pedido.clienteId, {
      enderecoEmRevisao: null,
      ...(cliente.pontoDoEndereco ? { pontoDoEndereco: null } : {}),
    });
    await liberarPedidosEmRevisao(repo, pedido.clienteId, status);
    return { ok: true, status };
  }

  // O ponto vencido sai ANTES da reclassificação: com a coordenada ainda no
  // cadastro, classificarDestino curto-circuitaria em 'pronto_para_rota' e o
  // endereço novo nunca seria geocodificado. Junto do pin e da trilha vai o
  // dossiê: a foto da fachada e as observações ("portão azul", "entrar pela
  // lateral") descrevem o local ANTIGO e no endereço novo enganariam o
  // motorista tanto quanto o pin vencido.
  const limpeza = {
    coordenada: null,
    statusMapeamento: 'nao_mapeado',
    mapeadoPor: null,
    mapeadoEm: null,
    trilhaAtivaId: null,
    fotoReferenciaPath: null,
    observacoes: '',
    enderecoEmRevisao: null,
    // O mesmo GPS do cadastro não pode voltar na próxima planilha.
    pontoDescartado: cliente.coordenada,
    pontoDoEndereco: null,
  } satisfies Partial<Cliente>;
  const semPonto: Cliente = { ...cliente, ...limpeza };
  await repo.atualizarCliente(pedido.clienteId, limpeza);
  // A trilha aprendida levava ao endereço antigo: desativa para não reaparecer
  // como "anterior" num reaprendizado. Escrita separada de propósito — se ela
  // falhar sobra uma trilha ativa que ninguém lê (o cliente já não aponta para
  // ela), o que é bem menos grave do que o cadastro ficar com o ponto vencido.
  if (cliente.trilhaAtivaId) await repo.atualizarTrilha(cliente.trilhaAtivaId, { ativa: false });

  const status = await classificarDestino(pedido.clienteId, semPonto, repo, geocodificador, null);
  await liberarPedidosEmRevisao(repo, pedido.clienteId, status);
  // O pedido anterior do cliente (pronto, com o ponto velho) segue o ponto
  // novo — ou a falta dele. Sem isto, com a busca sem resultado, ele ficava
  // "pronto" de um cliente sem coordenada: fora do agrupamento, recusado na
  // prévia (sem ponto) e na exceção (já tem ponto) — preso em todas as telas.
  await realinharPedidosDoCliente(repo, pedido.clienteId, status === 'pronto_para_rota');
  return { ok: true, status };
}

/**
 * Rota × retirada (ver `retirada.ts`): metade das notas do dia nunca entra no
 * caminhão porque a revendedora vem ao CD buscar. O `modFrete` da NF-e sugere,
 * mas a palavra final é do Admin Estoque — e é REVERSÍVEL enquanto o pedido não
 * saiu: se a revendedora não aparecer, ele volta para a fila da rota.
 *
 * Escolher `retirada` NÃO apaga o pedido nem o esconde: ele fica na aba
 * Pedidos com status próprio, contável no fim do mês. Sumir seria pior que
 * errar, porque ninguém procura o que não sabe que existe.
 */
export async function decidirModoEntrega(
  repo: Repositorio,
  pedidoId: string,
  escolha: 'rota' | 'retirada',
): Promise<ResultadoDecisao> {
  if (escolha !== 'rota' && escolha !== 'retirada') {
    return { ok: false, status: 400, erro: 'Escolha inválida (rota ou retirada)' };
  }
  const pedido = await repo.obterPedido(pedidoId);
  if (!pedido) return { ok: false, status: 404, erro: 'Pedido não encontrado' };
  // O que já está no caminhão ou foi resolvido em campo não se desfaz daqui —
  // para tirar de uma rota publicada existe o caminho próprio (remover.ts).
  if (pedido.status === 'em_rota' || pedido.status === 'entregue' || pedido.status === 'insucesso') {
    return {
      ok: false,
      status: 409,
      erro: `Nota ${pedido.numeroNota} já saiu para a rota — use a aba Rotas para desfazer`,
    };
  }

  if (escolha === 'retirada') {
    return gravarSeAindaNoStatus(repo, pedidoId, pedido, {
      ...pedido,
      modoEntrega: 'retirada',
      status: 'retirada',
    });
  }

  // escolha === 'rota': só volta ao fluxo normal quando as OUTRAS perguntas da
  // nota já foram respondidas. A mesma nota pode levantar as três, e responder
  // esta não responde as de endereço.
  const comEscolha: Pedido = { ...pedido, modoEntrega: 'rota' };
  const cliente = await repo.obterCliente(pedido.clienteId);
  const entregaEmAberto =
    Boolean(pedido.enderecoEntrega) && pedido.usarEnderecoEntrega === undefined;
  // O marcador do cadastro vive no CLIENTE (`enderecoEmRevisao`), não no
  // pedido: `enderecoAnterior` fica no doc mesmo depois de respondida. Ler o
  // cliente é o que distingue "ainda em aberto" de "já resolvida" — sem isso,
  // reverter uma retirada para rota reabriria uma pergunta já fechada.
  const cadastroEmAberto = Boolean(pedido.enderecoAnterior) && Boolean(cliente?.enderecoEmRevisao);
  if (entregaEmAberto || cadastroEmAberto) {
    return gravarSeAindaNoStatus(repo, pedidoId, pedido, { ...comEscolha, status: 'pendente_de_decisao' });
  }

  // statusForaDeRota, e não `cliente.coordenada` direto: se o Admin Estoque
  // respondeu "usar endereço de entrega" ANTES desta pergunta, o ponto do
  // pedido é o override — mandá-lo para mapeamento em campo descartaria um pin
  // que já foi cravado no mapa.
  const status = statusForaDeRota(comEscolha, Boolean(cliente?.coordenada));
  return gravarSeAindaNoStatus(repo, pedidoId, pedido, { ...comEscolha, status });
}

/**
 * Grava a decisão SÓ se o pedido ainda está no status em que foi lido. Entre a
 * leitura e a escrita há idas ao banco, e o `set` cego por cima de uma
 * publicação confirmada nesse meio deixava a rota com uma parada de um pedido
 * que diz "retirada"; por cima do cancelado que a importação acabara de
 * apagar, recriava o pedido que o ERP cancelou.
 */
async function gravarSeAindaNoStatus(
  repo: Repositorio,
  pedidoId: string,
  lido: Pedido,
  novo: Pedido,
): Promise<ResultadoDecisao> {
  const conflitos = await repo.atualizarPedidosSeStatus([{ id: pedidoId, statusEsperado: lido.status, dados: novo }]);
  if (conflitos.length > 0) {
    return {
      ok: false,
      status: 409,
      erro: `Nota ${lido.numeroNota} mudou enquanto a decisão era gravada (entrou numa rota ou foi apagado) — atualize a tela`,
    };
  }
  return { ok: true, status: novo.status };
}

/**
 * Refaz o ponto de um cliente a pedido do Admin Estoque (RF-23). Existe porque
 * havia um beco sem saída: uma vez `mapeado`, o pin não tem correção. O app do
 * motorista só oferece o ajuste para destino `aproximado`/`nao_mapeado`, então
 * um pin marcado no lugar errado — um teste feito dentro do CD, um toque torto
 * em movimento — virava o ponto oficial de entrega daquele cliente para sempre.
 *
 * Descarta coordenada, autoria e trilha, e reclassifica pelo endereço atual
 * (geocodifica se der; senão volta para mapeamento em campo). **Preserva o
 * dossiê**: pin errado não invalida a foto da fachada nem as observações do
 * local — quem descarta o dossiê é a mudança de endereço (seção 8.3), porque
 * ali o LUGAR mudou.
 */
export async function refazerPontoDoCliente(
  repo: Repositorio,
  clienteId: string,
  geocodificador: Geocodificador | null = null,
): Promise<ResultadoDecisao> {
  const cliente = await repo.obterCliente(clienteId);
  if (!cliente) return { ok: false, status: 404, erro: 'Cliente não encontrado' };

  const limpeza = {
    coordenada: null,
    statusMapeamento: 'nao_mapeado',
    mapeadoPor: null,
    mapeadoEm: null,
    trilhaAtivaId: null,
    // Descartado de propósito: o GPS errado do cadastro voltava como pin exato
    // na planilha do dia seguinte, desfazendo o "refazer". A busca abaixo (e a
    // localização em lotes) também o recusa: o mesmo endereço devolve o mesmo
    // ponto, e ele voltava como exato na hora.
    pontoDescartado: cliente.coordenada,
    // "Refazer" é o Admin pedindo a busca de novo: uma marca antiga de "sem
    // resultado" não pode impedi-la.
    buscaSemResultado: null,
    // O "endereço desatualizado" comparava com o local que acabou de ser
    // descartado — não há mais o que conferir.
    pontoDoEndereco: null,
  } satisfies Partial<Cliente>;
  await repo.atualizarCliente(clienteId, limpeza);
  if (cliente.trilhaAtivaId) await repo.atualizarTrilha(cliente.trilhaAtivaId, { ativa: false });

  const status = await classificarDestino(
    clienteId,
    { ...cliente, ...limpeza },
    repo,
    geocodificador,
    null,
  );

  // Os pedidos ainda não roteirizados seguem o ponto: sem isto, um pedido
  // continuaria marcado "pronto para rota" apontando para um cliente que
  // acabou de ficar sem coordenada, e só a montagem da rota reclamaria.
  // Por pedido: o override de entrega (8.4) não veio do cliente e não morre
  // com o ponto dele.
  await realinharPedidosDoCliente(repo, clienteId, status === 'pronto_para_rota');

  return { ok: true, status };
}

/**
 * Os pedidos do cliente que ainda esperam rota seguem o ponto dele (por
 * pedido: o override de entrega, 8.4, não morre com o ponto do cliente).
 * Gravação condicional: um pedido publicado no meio não é desfeito.
 */
async function realinharPedidosDoCliente(
  repo: Repositorio,
  clienteId: string,
  clienteTemPonto: boolean,
): Promise<void> {
  const alteracoes: Array<{ id: string; statusEsperado: StatusPedido; dados: Pedido }> = [];
  for (const { id, ...pedido } of await repo.pedidosDoCliente(clienteId)) {
    if (pedido.status !== 'pronto_para_rota' && pedido.status !== 'pendente_de_mapeamento') continue;
    const novo = statusForaDeRota(pedido, clienteTemPonto);
    if (pedido.status !== novo) alteracoes.push({ id, statusEsperado: pedido.status, dados: { ...pedido, status: novo } });
  }
  await repo.atualizarPedidosSeStatus(alteracoes);
}

/**
 * O mesmo para vários clientes que ACABARAM de ganhar ponto (o GPS da base de
 * revendedoras): os pedidos deles que esperavam a localização paga saem prontos.
 * Uma consulta filtrada para todos, não a coleção inteira por cliente.
 */
export async function realinharPedidosDosClientes(repo: Repositorio, comPonto: Set<string>): Promise<void> {
  if (comPonto.size === 0) return;
  const alteracoes: Array<{ id: string; statusEsperado: StatusPedido; dados: Pedido }> = [];
  for (const { id, ...pedido } of await repo.pedidosComStatus('pendente_de_mapeamento')) {
    if (!comPonto.has(pedido.clienteId)) continue;
    const novo = statusForaDeRota(pedido, true);
    if (pedido.status !== novo) alteracoes.push({ id, statusEsperado: pedido.status, dados: { ...pedido, status: novo } });
  }
  await repo.atualizarPedidosSeStatus(alteracoes);
}

/**
 * Solta os pedidos que estavam presos SÓ pela revisão do ponto (seção 8.3) —
 * inclusive o que motivou a decisão. Uma remessa com várias notas do mesmo
 * cliente faz a pergunta uma vez, não uma por nota. Quem ainda deve a decisão
 * de endereço de ENTREGA (seção 8.4) fica na fila: são perguntas diferentes.
 */
async function liberarPedidosEmRevisao(
  repo: Repositorio,
  clienteId: string,
  status: StatusPedido,
): Promise<void> {
  const alteracoes: Array<{ id: string; statusEsperado: StatusPedido; dados: Pedido }> = [];
  for (const { id, ...dados } of await repo.pedidosDoCliente(clienteId)) {
    if (dados.status !== 'pendente_de_decisao' || !dados.enderecoAnterior) continue;
    if (dados.enderecoEntrega && dados.usarEnderecoEntrega === undefined) continue;
    // Mesma razão dos outros dois pontos: a nota pode ter ficado presa também
    // pela escolha entre rota e retirada, que esta liberação não responde.
    if (aguardandoEscolhaDeModo(dados)) continue;
    // Por pedido, não o status-base direto: quem tem override de entrega (8.4)
    // carrega o próprio ponto e sai pronto mesmo que o cliente tenha acabado de
    // perder o dele num remapeamento.
    alteracoes.push({
      id,
      statusEsperado: 'pendente_de_decisao',
      dados: { ...dados, status: statusForaDeRota(dados, status === 'pronto_para_rota') },
    });
  }
  // Condicional, como o realinhar: o `set` cego do doc lido antes recriava o
  // pedido apagado (cancelado no ERP) no meio da decisão.
  await repo.atualizarPedidosSeStatus(alteracoes);
}

/**
 * O inverso da liberação: pedido que JÁ estava pronto quando a mudança de
 * endereço do cliente chegou também espera a decisão (seção 8.3). A revisão só
 * segurava a nota que a abriu, e as outras do mesmo cliente seguiam prontas —
 * a rota imprimia o endereço NOVO e navegava para o ponto do ANTIGO. Roda no
 * fim de cada importação, para qualquer origem (XML, planilha, romaneio) e
 * qualquer ordem de chegada das notas na remessa. Quem tem override de entrega
 * (8.4) carrega o próprio ponto e não depende do cadastro. Devolve quantos
 * foram segurados.
 *
 * Segura os dos DOIS CDs — o endereço é do cliente, que pode ter pedido nos
 * dois —, mas com `cdDaConta` conta só os dela: são os que ela vai achar na aba
 * Decisões.
 */
export async function segurarProntosEmRevisao(repo: Repositorio, cdDaConta: string | null = null): Promise<number> {
  const emRevisao = new Map(
    (await repo.clientesComEnderecoEmRevisao()).map((c) => [c.id, c.enderecoEmRevisao!] as const),
  );
  if (emRevisao.size === 0) return 0;
  const alteracoes: Array<{ id: string; statusEsperado: StatusPedido; dados: Pedido }> = [];
  for (const { id, ...pedido } of await repo.pedidosComStatus('pronto_para_rota')) {
    const anterior = emRevisao.get(pedido.clienteId);
    if (!anterior) continue;
    if (pedido.usarEnderecoEntrega === true && pedido.coordenadaEntrega) continue;
    alteracoes.push({
      id,
      statusEsperado: 'pronto_para_rota',
      dados: { ...pedido, status: 'pendente_de_decisao', enderecoAnterior: anterior },
    });
  }
  // Condicional: o pedido publicado no meio não sai da rota pelas costas.
  const pulados = new Set(await repo.atualizarPedidosSeStatus(alteracoes));
  return alteracoes.filter((a) => !pulados.has(a.id) && (!cdDaConta || a.dados.cdId === cdDaConta)).length;
}

/**
 * `segurarProntosEmRevisao` com o aviso no relatório — o fim comum de toda
 * entrada de pedido. O pedido DIGITADO ficava de fora: abria a revisão do
 * cliente e o pedido dela que veio no romaneio da manhã seguia pronto, na
 * montagem, e a prévia que o incluísse era recusada inteira.
 */
export async function segurarProntosEAvisar(
  repo: Repositorio,
  relatorio: RelatorioImportacao,
  cdDaConta: string | null = null,
): Promise<void> {
  const segurados = await segurarProntosEmRevisao(repo, cdDaConta);
  if (segurados === 0) return;
  relatorio.pendentesDeDecisao += segurados;
  relatorio.alertas.push({
    clienteId: 'endereco-em-revisao',
    // O painel mostra "<nome>: <mensagem>".
    nome: 'Endereço mudou',
    mensagem: `${segurados} pedido(s) que já estavam prontos foram para a aba Decisões: o endereço do cliente mudou, e a rota sairia com o endereço novo e o ponto do antigo.`,
  });
}

export { ehEnderecoRural };

/**
 * Soma dois relatórios de importação num só — a remessa pode misturar XMLs e a
 * planilha do ERP na mesma leva, e o operador lê UM resultado. Contadores
 * somam; listas concatenam na ordem de processamento.
 */
export function mesclarRelatorios(
  destino: RelatorioImportacao,
  origem: RelatorioImportacao,
): RelatorioImportacao {
  destino.total += origem.total;
  destino.importados += origem.importados;
  destino.duplicados += origem.duplicados;
  destino.prontosParaRota += origem.prontosParaRota;
  destino.pendentesDeMapeamento += origem.pendentesDeMapeamento;
  destino.pendentesDeDecisao += origem.pendentesDeDecisao;
  destino.geocodificados += origem.geocodificados;
  destino.aproximados += origem.aproximados;
  destino.semCarga += origem.semCarga;
  if (origem.retiradaAConfirmar) {
    destino.retiradaAConfirmar = (destino.retiradaAConfirmar ?? 0) + origem.retiradaAConfirmar;
  }
  if (origem.retiradas) destino.retiradas = (destino.retiradas ?? 0) + origem.retiradas;
  if (origem.canceladas) destino.canceladas = (destino.canceladas ?? 0) + origem.canceladas;
  if (origem.canceladasApagadas) {
    destino.canceladasApagadas = (destino.canceladasApagadas ?? 0) + origem.canceladasApagadas;
  }
  if (origem.jaEntregues) destino.jaEntregues = (destino.jaEntregues ?? 0) + origem.jaEntregues;
  // `!== undefined`, não "se tiver valor": o cadastro reimportado sem mudança
  // devolve 0 novas / 0 atualizadas, e o zero precisa chegar à tela — senão o
  // operador não sabe se o cadastro foi lido.
  for (const campo of ['romaneios', 'semCadastro', 'foraDoCd', 'revendedoras', 'clientesAtualizados'] as const) {
    if (origem[campo] !== undefined) destino[campo] = (destino[campo] ?? 0) + origem[campo];
  }
  if (origem.folhas) destino.folhas = [...(destino.folhas ?? []), ...origem.folhas];
  if (origem.romaneiosSemMotorista) {
    destino.romaneiosSemMotorista = [...(destino.romaneiosSemMotorista ?? []), ...origem.romaneiosSemMotorista];
  }
  if (origem.clientesACompletar) {
    destino.clientesACompletar = [...(destino.clientesACompletar ?? []), ...origem.clientesACompletar];
  }
  destino.rejeitados.push(...origem.rejeitados);
  destino.alertas.push(...origem.alertas);
  for (const [cd, n] of Object.entries(origem.porCd)) {
    destino.porCd[cd] = (destino.porCd[cd] ?? 0) + n;
  }
  return destino;
}
