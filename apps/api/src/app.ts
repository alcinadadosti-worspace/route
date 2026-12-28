import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import {
  importarXmls,
  decidirEnderecoEntrega,
  decidirModoEntrega,
  decidirMudancaEndereco,
  refazerPontoDoCliente,
  mesclarRelatorios,
  segurarProntosEAvisar,
  type ArquivoXml,
} from './importacao/servico.js';
import { importarPlanilha } from './importacao/servico-planilha.js';
import { importarCadastro } from './importacao/servico-cadastro.js';
import { importarPedidoDigitado, importarRomaneios } from './importacao/servico-romaneio.js';
import {
  aindaACompletar,
  buscarNaBase,
  candidatasDoCliente,
  salvarDadosDoCliente,
} from './importacao/dados-cliente.js';
import { localizarEnderecos } from './importacao/geocodificacao-lote.js';
import { removerPedido, removerRota } from './rotas/remover.js';
import { alterarLiberacao } from './rotas/liberacao.js';
import { naoEntreguePeloPainel, reconciliarComEntregas, sinalDeConfirmacaoPerdida } from './rotas/reconciliar.js';
import { dispensarEnderecoDesatualizado } from './importacao/endereco-desatualizado.js';
import { darBaixa } from './rotas/baixa.js';
import { agruparPorRegiao, diaEmAlagoas, type BaixaPedida } from '@rota/shared';
import { FORMATO_PEDIDO_ID, FORMATO_ROTA_ID } from './rotas/comum.js';
import { calcularProdutividade, validarJanela } from './produtividade.js';
import { previaDeRota, type EntradaPrevia } from './rotas/previa.js';
import { publicarRota, type EntradaPublicacao } from './rotas/publicar.js';
import { trocarObservacaoDaRota } from './rotas/observacao.js';
import { sugerirOrdemDeParadas } from './rotas/ordem-sugerida.js';
import { recalcularTracado } from './rotas/rerota.js';
import { processarTrilhasBrutas, type RelatorioProcessamento } from './trilhas/processar.js';
import type { Repositorio } from './db/repositorio.js';
import { RepositorioDoCd } from './db/repositorio-do-cd.js';
import type { Geocodificador } from './geocodificacao/google.js';
import type { ClienteOsrm } from './rotas/osrm.js';
import type { Autenticador, UsuarioAutenticado } from './auth/autenticador.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** Preenchido pelo hook de autenticação; null quando a API roda sem ela. */
    usuario: UsuarioAutenticado | null;
  }
}

export interface OpcoesApp {
  repo: Repositorio;
  geocodificador?: Geocodificador | null;
  osrm?: ClienteOsrm | null;
  /** Verificador de ID token. Ausente = API aberta (dev/CI sem credenciais). */
  autenticador?: Autenticador | null;
}

/** Papel exigido por rota (custom claim). Ausente = qualquer usuário logado. */
interface ConfigRota {
  papeis?: string[];
}
const ESCRITORIO = ['admin', 'operador'];
const TODOS = ['admin', 'operador', 'motorista'];
/**
 * O clienteId vira caminho de documento: validar fecha a injeção de caminho,
 * como no rotaId e na chave do pedido. DOIS formatos legítimos: hash hex de 64
 * (cliente vindo de XML ou de romaneio fora da base) e código Pessoa do ERP,
 * numérico. A guarda original só conhecia o hash — e rejeitava com 404 o
 * refazer-ponto de TODO cliente importado da planilha, que hoje é a base inteira.
 */
const ID_DE_CLIENTE = /^([0-9a-f]{64}|\d{1,20})$/;
/** Rotas públicas (sem token). O resto é deny-by-default. */
const ROTAS_PUBLICAS = new Set(['/health']);

/** As recusas do Fastify e do multipart que o painel pode provocar, em pt-BR. */
const MENSAGENS_DO_FASTIFY: Record<string, string> = {
  FST_ERR_CTP_INVALID_JSON_BODY: 'O corpo da requisição não é um JSON válido',
  FST_ERR_CTP_EMPTY_JSON_BODY: 'A requisição veio sem corpo',
  FST_ERR_CTP_BODY_TOO_LARGE: 'A requisição é grande demais',
  FST_ERR_CTP_INVALID_MEDIA_TYPE: 'Tipo de conteúdo não aceito',
  FST_ERR_CTP_INVALID_CONTENT_LENGTH: 'Tamanho da requisição não confere',
  FST_INVALID_MULTIPART_CONTENT_TYPE: 'Envie os arquivos como upload (multipart)',
  FST_NO_FORM_DATA: 'Nenhum arquivo no envio',
  FST_PROTO_VIOLATION: 'Requisição recusada',
  FST_ERR_INVALID_URL: 'Endereço inválido',
};

function extrairBearer(cabecalho: string | undefined): string | null {
  if (!cabecalho) return null;
  const [tipo, valor] = cabecalho.split(' ');
  return tipo === 'Bearer' && valor ? valor : null;
}

export async function criarApp({
  repo: base,
  geocodificador = null,
  osrm = null,
  autenticador = null,
}: OpcoesApp): Promise<FastifyInstance> {
  const app = Fastify({ logger: true });
  /** Rota aberta → assinatura em que a última reconciliação não achou nada
   * (ver `sinalDeConfirmacaoPerdida`). Na memória do processo: reiniciar a API
   * custa uma conferência por rota, não mais. */
  const conferidaSemFalta = new Map<string, string>();
  /** Última conferência das rotas FECHADAS recentes (ver o acompanhamento). */
  let fechadasConferidasEm = 0;
  /** As fechadas da última conferência: a assinatura delas também fica. */
  let fechadasConferidas = new Set<string>();

  /**
   * O CD da conta do escritório; null = geral (ou API sem autenticação). O
   * motorista não entra: o que ele alcança sai das rotas dele.
   */
  const cdDe = (req: FastifyRequest): string | null =>
    req.usuario && ESCRITORIO.includes(req.usuario.papel) ? (req.usuario.cd ?? null) : null;
  const reposPorCd = new Map<string, Repositorio>();
  /**
   * O banco como ESTA conta o vê (ver `RepositorioDoCd`). Todo handler lê por
   * aqui. O `base`, sem filtro, é só para o que é manutenção dos dois CDs —
   * importação (dedupe), reconciliação, trilhas — e cada uso diz por quê.
   */
  function repoDe(req: FastifyRequest): Repositorio {
    const cd = cdDe(req);
    if (!cd) return base;
    let repo = reposPorCd.get(cd);
    if (!repo) reposPorCd.set(cd, (repo = new RepositorioDoCd(base, cd)));
    return repo;
  }

  // CORS: com `ORIGENS_PERMITIDAS` (lista separada por vírgula) só os PWAs
  // conhecidos passam — mesmo endurecimento já aplicado ao bucket do Storage.
  // Sem a env var, reflete qualquer origem, como antes: a autenticação é por
  // Bearer token (nada de cookie/sessão ambiente), então CORS aberto não
  // concede credencial — restringir é defesa em profundidade, não a tranca.
  const origens = (process.env.ORIGENS_PERMITIDAS ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  await app.register(cors, { origin: origens.length > 0 ? origens : true });
  await app.register(multipart, {
    // O teto de 60 nasceu da premissa "uma remessa é dezenas de notas" — e a
    // realidade a derrubou: o lote diário do ERP é ~125 notas e o Admin Estoque
    // importa até um CICLO inteiro de uma vez (2046 arquivos, medido). Com
    // streaming o pico de memória é ~1 arquivo independente da contagem, então
    // o teto protege contra abuso, não contra a remessa real: 4000 cobre um
    // ciclo com folga e continua sendo um limite.
    // `parts` TAMBÉM, e maior que files: o default do plugin é 1000 partes e
    // ele conta arquivos + campos — sem isto, um ciclo de 2046 arquivos parava
    // em 1000 mesmo com `files` folgado (pego por teste, não por sorte).
    // Campos de texto não existem neste upload: sem teto, 300 campos de 1 MB
    // ficavam em memória (+477 MB medidos) antes de qualquer validação.
    limits: { fileSize: 5 * 1024 * 1024, files: 4000, parts: 4200, fieldSize: 64 * 1024, fields: 20 },
  });

  // Autenticação (seção 13): verifica o ID token do Firebase. Deny-by-default
  // — só as ROTAS_PUBLICAS dispensam token; todo o resto exige. A decisão é
  // pela ROTA CASADA (`routeOptions.url`, já normalizada pelo find-my-way), e
  // NÃO por `req.url` cru: um alvo em forma absoluta (`GET http://host/api/x`,
  // válido em HTTP/1.1) deixa `req.url` sem começar por `/api/` e furaria um
  // gate por prefixo, embora case o handler — seria bypass total da auth.
  // OPTIONS passa (preflight CORS não leva Authorization). Sem autenticador a
  // API segue aberta — só em dev/CI sem credenciais, avisado no log da subida.
  app.decorateRequest('usuario', null);
  if (autenticador) {
    app.addHook('onRequest', async (req, reply) => {
      if (req.method === 'OPTIONS') return;
      const rota = req.routeOptions?.url;
      if (rota && ROTAS_PUBLICAS.has(rota)) return;
      const token = extrairBearer(req.headers.authorization);
      if (!token) return reply.code(401).send({ erro: 'Autenticação necessária' });
      const usuario = await autenticador.verificar(token);
      if (!usuario) return reply.code(401).send({ erro: 'Token inválido ou expirado' });
      // Handlers que decidem por DONO (não só por papel) leem daqui.
      req.usuario = usuario;
      const papeis = (req.routeOptions?.config as ConfigRota | undefined)?.papeis;
      if (papeis && !papeis.includes(usuario.papel)) {
        return reply.code(403).send({ erro: 'Sem permissão para esta operação' });
      }
    });
  }

  app.get('/health', async () => ({ ok: true, servico: 'rota-api' }));

  // RF-01: upload múltiplo de XMLs procNFe, com relatório de importação (RF-04).
  // Streaming: lê e parseia uma nota por vez (pico de memória ~1 arquivo, não
  // a remessa toda), passando um gerador para o serviço.
  app.post('/api/importacoes', { config: { papeis: ESCRITORIO } }, async (req, reply) => {
    // Erro NO MEIO do stream (limite de arquivos/tamanho estourado): como a
    // importação é streaming, o que veio antes JÁ FOI GRAVADO. Deixar o erro
    // virar 500 esconderia a importação parcial — o operador não saberia que
    // metade entrou. O erro vira uma linha no relatório, e reenviar a remessa
    // inteira é seguro (dedupe pela chave de acesso).
    let erroDeStream: string | null = null;
    // A planilha do ERP (xlsx), o cadastro de revendedoras (xlsx) e os
    // romaneios do Boticário (pdf) entram pela MESMA porta dos XMLs: o operador
    // solta o que tiver. Os XMLs seguem em streaming; o resto é bufferizado
    // (arquivos de poucos MB) e processado depois que o stream termina.
    const planilhas: Array<{ nome: string; conteudo: Buffer }> = [];
    const romaneios: Array<{ nome: string; conteudo: Buffer }> = [];
    // Esses ficam em memória até o fim do stream (os XMLs não): sem teto, 80
    // partes .xlsx de 5 MB subiam +428 MB na instância de 512 MB. Uma planilha
    // real do ciclo inteiro tem ~1 MB, o cadastro 1,4 MB, um romaneio 80 KB.
    const TETO_PLANILHAS = 20 * 1024 * 1024;
    let bytesDePlanilha = 0;
    // Para a mensagem do teto por arquivo dizer QUAL arquivo passou.
    let arquivoAtual = '';
    async function* lerArquivos(): AsyncIterable<ArquivoXml> {
      try {
        for await (const parte of req.files()) {
          arquivoAtual = parte.filename;
          const buffer = await parte.toBuffer();
          const nome = parte.filename.toLowerCase();
          if (nome.endsWith('.xlsx') || nome.endsWith('.pdf')) {
            bytesDePlanilha += buffer.length;
            if (bytesDePlanilha > TETO_PLANILHAS) {
              erroDeStream = 'planilhas e PDFs somando mais de 20 MB numa remessa — envie em partes';
              return;
            }
            (nome.endsWith('.pdf') ? romaneios : planilhas).push({ nome: parte.filename, conteudo: buffer });
            continue;
          }
          yield { nome: parte.filename, conteudo: buffer.toString('utf8') };
        }
      } catch (e) {
        // O teto por arquivo (5 MB) é o que barra o cadastro COMPLETO de
        // revendedoras (14,6 MB, 130 MB descomprimido — derrubaria a instância
        // de 512 MB). A mensagem crua do plugin, "request file too large", não
        // dizia ao operador qual arquivo nem o que fazer. A explicação do
        // cadastro só cabe a .xlsx: num PDF ou XML grande ela despistava.
        const grande = (e as { code?: string })?.code === 'FST_REQ_FILE_TOO_LARGE';
        erroDeStream = grande
          ? `"${arquivoAtual}" passa de 5 MB` +
            (arquivoAtual.toLowerCase().endsWith('.xlsx')
              ? '. O cadastro COMPLETO de revendedoras e as planilhas de pedidos do ano são grandes demais para o painel — são carregados direto no banco, uma vez; para atualizar pelo painel, exporte só as revendedoras ativas ou um período menor'
              : '; os arquivos depois dele não foram lidos')
          : e instanceof Error
            ? MENSAGENS_DO_FASTIFY[(e as { code?: string }).code ?? ''] ?? e.message
            : 'falha na leitura do upload';
      }
    }
    // A base inteira, com o CD da conta à parte: o dedupe tem de enxergar o
    // pedido que já entrou pelo outro CD.
    const cdPermitido = cdDe(req);
    const relatorio = await importarXmls(lerArquivos(), base, geocodificador, cdPermitido);
    // ORDEM: o cadastro de revendedoras antes dos romaneios — é nele que o
    // romaneio acha o código e o telefone de cada destinatária. Soltos juntos
    // na ordem inversa, todas entrariam como cliente novo, sem telefone.
    const planilhasDePedidos: typeof planilhas = [];
    for (const planilha of planilhas) {
      const doCadastro = await importarCadastro(planilha.nome, planilha.conteudo, base);
      if (doCadastro) mesclarRelatorios(relatorio, doCadastro);
      else planilhasDePedidos.push(planilha);
    }
    if (romaneios.length > 0) {
      // O CD que o operador escolheu para a folha impressa SEM motorista (o
      // painel pergunta e reenvia só ela). Só vale para "Motorista:" em
      // branco — `cdDoRomaneio` ignora para folha com motorista.
      const { cdSemMotorista } = (req.query ?? {}) as { cdSemMotorista?: unknown };
      mesclarRelatorios(
        relatorio,
        await importarRomaneios(romaneios, base, {
          cdPermitido,
          cdSemMotorista: typeof cdSemMotorista === 'string' && cdSemMotorista !== '' ? cdSemMotorista : undefined,
        }),
      );
    }
    for (const planilha of planilhasDePedidos) {
      mesclarRelatorios(
        relatorio,
        await importarPlanilha(planilha.nome, planilha.conteudo, base, { cdPermitido }),
      );
    }
    if (relatorio.total === 0) {
      return reply
        .code(400)
        .send({ erro: erroDeStream ?? 'Nenhum arquivo enviado' });
    }
    // Depois de TODAS as origens: a nota que abre a revisão de endereço pode
    // chegar depois das outras do mesmo cliente, na mesma remessa ou não.
    // Um alerta de "a localizar" só, com o tamanho REAL da fila (o mesmo número
    // do botão): cada planilha e romaneio punha o seu, com a contagem só da
    // sua parte, e as notas XML sem ponto não entravam em nenhum.
    const ALERTA_LOCALIZAR = 'Endereços a localizar';
    const tinhaAlertaDeLocalizar = relatorio.alertas.some((a) => a.nome === ALERTA_LOCALIZAR);
    relatorio.alertas = relatorio.alertas.filter((a) => a.nome !== ALERTA_LOCALIZAR);
    const naFila =
      geocodificador && (tinhaAlertaDeLocalizar || relatorio.pendentesDeMapeamento > 0)
        ? (await repoDe(req).clientesComEntregaPendente()).size
        : 0;
    if (naFila > 0) {
      relatorio.alertas.push({
        clienteId: '',
        nome: ALERTA_LOCALIZAR,
        mensagem: `${naFila} cliente(s) com entrega ainda sem ponto no mapa. Use o botão "Localizar endereços", acima do relatório — a busca é paga e roda em lotes, por isso não vai junto com a importação.`,
      });
    }
    await segurarProntosEAvisar(base, relatorio, cdPermitido);
    if (erroDeStream) {
      relatorio.rejeitados.push({
        arquivo: '(remessa interrompida)',
        motivo: `Upload interrompido (${erroDeStream}) — o que aparece acima FOI importado; reenvie a remessa completa, os repetidos são ignorados.`,
      });
    }
    return relatorio;
  });

  // Localiza no mapa os endereços que a importação deixou pendentes. É passo
  // SEPARADO porque a busca é paga e lenta: com ~1300 endereços novos por
  // ciclo, fazer isso dentro da importação estourava o tempo da requisição (o
  // navegador reportava como erro de CORS). O painel chama em lotes e mostra
  // progresso; `restantes` diz quando parar.
  // Quantos clientes esperam a busca — para o painel mostrar o botão de
  // localizar com o tamanho da fila sem precisar reimportar nada. Não busca.
  app.get('/api/geocodificacoes', { config: { papeis: ESCRITORIO } }, async (req) => ({
    restantes: geocodificador ? (await repoDe(req).clientesComEntregaPendente()).size : 0,
  }));

  // Um lote de cada vez, para TODOS: dois laços em paralelo (duas abas, dois
  // operadores) pegavam a mesma fila e pagavam a busca do mesmo endereço duas
  // vezes — 800 chamadas para 400 endereços, medido. Em fila, o segundo lote
  // já encontra com ponto o que o primeiro achou.
  let filaDeLocalizacao: Promise<unknown> = Promise.resolve();
  app.post('/api/geocodificacoes', { config: { papeis: ESCRITORIO } }, async (req) => {
    // `pular` acumula as FALHAS das chamadas anteriores: endereço que a Google
    // não localiza continua sem coordenada e voltaria à frente da fila. Sem
    // saltar, o painel repetiria o mesmo lote para sempre — pagando por ele.
    const corpo = (req.body ?? {}) as { pular?: number };
    const pular = Number.isFinite(corpo.pular) ? Math.max(0, Number(corpo.pular)) : 0;
    const vez = filaDeLocalizacao.then(() => localizarEnderecos(repoDe(req), geocodificador, { pular }));
    filaDeLocalizacao = vez.catch(() => undefined);
    return vez;
  });

  // `?escopo=ativos`: sem os ENTREGUES — o histórico que a montagem de rota e
  // a fila não usam, e que cresce a cada entrega. Sem escopo, tudo (a aba
  // Pedidos e a de Romaneios mostram o histórico).
  app.get('/api/pedidos', { config: { papeis: ESCRITORIO } }, async (req) => {
    const { escopo } = req.query as { escopo?: string };
    return escopo === 'ativos' ? repoDe(req).pedidosAtivos() : repoDe(req).listarPedidos();
  });

  // Busca exata no histórico (nº do pedido, da nota, do romaneio, código do
  // site): a montagem só carrega os ativos e, sem isto, o pedido já entregue
  // procurado na lupa simplesmente não aparecia.
  app.get('/api/pedidos/busca', { config: { papeis: ESCRITORIO } }, async (req, reply) => {
    const termo = String((req.query as { termo?: string }).termo ?? '').trim();
    // Vira id de documento numa das consultas: barra e vazio quebram o Firestore.
    if (!/^[A-Za-z0-9-]{1,64}$/.test(termo)) return reply.code(400).send({ erro: 'Busca por número ou código' });
    return repoDe(req).pedidosPorCodigo(termo);
  });

  // A aba Decisões: os pedidos esperando decisão e SÓ os clientes deles. Ela
  // lia as duas coleções inteiras para mostrar, quase sempre, nenhum cartão.
  app.get('/api/decisoes', { config: { papeis: ESCRITORIO } }, async (req) => {
    const pedidos = await repoDe(req).pedidosComStatus('pendente_de_decisao');
    const clientes = await repoDe(req).clientesPorIds([...new Set(pedidos.map((p) => p.clienteId))]);
    return { pedidos, clientes };
  });

  // O número no ícone da aba Decisões: pedidos esperando o Admin Estoque (o
  // endereço mudou num cliente que já tinha ponto; rota ou retirada a
  // confirmar). Sem ele, a pendência ficava escondida numa aba que ninguém
  // abria — e o pedido não entrava em rota nenhuma.
  app.get('/api/decisoes/pendentes', { config: { papeis: ESCRITORIO } }, async (req) => ({
    total: await repoDe(req).contarPedidosComStatus('pendente_de_decisao'),
  }));

  // Seção 8.4: Admin Estoque resolve a ambiguidade de endereço (entrega em local
  // diverso). Escolhe fiscal ou entrega; a escolha vira override no pedido, sem
  // tocar o cadastro do cliente. `coordenada` (opcional) é o pin ajustado no mapa.
  app.post(
    '/api/pedidos/:chave/endereco-entrega',
    { config: { papeis: ESCRITORIO } },
    async (req, reply) => {
      const { chave } = req.params as { chave: string };
      // O id vira caminho de documento no Firestore: validar evita que um id
      // malformado vire caminho inválido (500 cru) — ver FORMATO_PEDIDO_ID.
      if (!FORMATO_PEDIDO_ID.test(chave)) {
        return reply.code(404).send({ erro: 'Pedido não encontrado' });
      }
      const corpo = (req.body ?? {}) as {
        escolha?: 'fiscal' | 'entrega';
        coordenada?: { lat: number; lng: number } | null;
      };
      const resultado = await decidirEnderecoEntrega(
        repoDe(req),
        chave,
        corpo.escolha as 'fiscal' | 'entrega',
        corpo.coordenada ?? null,
      );
      if (!resultado.ok) return reply.code(resultado.status).send({ erro: resultado.erro });
      return { status: resultado.status };
    },
  );

  // Seção 8.3: o cadastro do cliente mudou de endereço e ele já tinha ponto. O
  // Admin Estoque confirma se o ponto atual sobrevive à mudança ou manda refazer —
  // 'remapear' descarta pin/trilha e reclassifica pelo endereço novo.
  app.post(
    '/api/pedidos/:chave/mudanca-endereco',
    { config: { papeis: ESCRITORIO } },
    async (req, reply) => {
      const { chave } = req.params as { chave: string };
      if (!FORMATO_PEDIDO_ID.test(chave)) {
        return reply.code(404).send({ erro: 'Pedido não encontrado' });
      }
      const corpo = (req.body ?? {}) as { escolha?: 'manter' | 'remapear' };
      const resultado = await decidirMudancaEndereco(
        repoDe(req),
        chave,
        corpo.escolha as 'manter' | 'remapear',
        geocodificador,
      );
      if (!resultado.ok) return reply.code(resultado.status).send({ erro: resultado.erro });
      return { status: resultado.status };
    },
  );

  // Rota × retirada: metade das notas do dia não sai no caminhão porque a
  // revendedora vem buscar no CD. O `modFrete` da nota sugere, o Admin Estoque
  // decide, e a escolha é reversível enquanto o pedido não saiu.
  app.post(
    '/api/pedidos/:chave/modo-entrega',
    { config: { papeis: ESCRITORIO } },
    async (req, reply) => {
      const { chave } = req.params as { chave: string };
      if (!FORMATO_PEDIDO_ID.test(chave)) {
        return reply.code(404).send({ erro: 'Pedido não encontrado' });
      }
      const corpo = (req.body ?? {}) as { escolha?: 'rota' | 'retirada' };
      const resultado = await decidirModoEntrega(
        repoDe(req),
        chave,
        corpo.escolha as 'rota' | 'retirada',
      );
      if (!resultado.ok) return reply.code(resultado.status).send({ erro: resultado.erro });
      return { status: resultado.status };
    },
  );

  // Liberar para a rota o que o ERP deixou de fora (retirada, ou "entregue"
  // segundo ele) — ou desfazer a liberação. Em lote: a lista é marcada às
  // dezenas (ver rotas/liberacao.ts).
  app.post('/api/pedidos/liberacao', { config: { papeis: ESCRITORIO } }, async (req, reply) => {
    const corpo = (req.body ?? {}) as { pedidoIds?: unknown; acao?: unknown };
    const quem = req.usuario?.uid ?? 'sem-autenticacao';
    const resultado = await alterarLiberacao(repoDe(req), corpo.pedidoIds, corpo.acao, quem);
    if (!resultado.ok) return reply.code(resultado.status).send({ erro: resultado.erro });
    return { alterados: resultado.alterados, recusados: resultado.recusados };
  });

  // Apagar nota. Se ela estiver numa rota publicada, a parada sai da rota
  // junto; só o que já foi executado em campo é intocável (ver remover.ts).
  app.delete('/api/pedidos/:chave', { config: { papeis: ESCRITORIO } }, async (req, reply) => {
    const { chave } = req.params as { chave: string };
    if (!FORMATO_PEDIDO_ID.test(chave)) {
      return reply.code(404).send({ erro: 'Pedido não encontrado' });
    }
    const resultado = await removerPedido(repoDe(req), chave);
    if (!resultado.ok) return reply.code(resultado.status).send({ erro: resultado.erro });
    return { apagado: chave, rotaApagada: resultado.rotaApagada ?? null };
  });

  // Desfazer uma rota publicada: os pedidos voltam a ficar disponíveis e a rota
  // desaparece do celular do motorista.
  app.delete('/api/rotas/:rotaId', { config: { papeis: ESCRITORIO } }, async (req, reply) => {
    const { rotaId } = req.params as { rotaId: string };
    const resultado = await removerRota(repoDe(req), rotaId);
    if (!resultado.ok) return reply.code(resultado.status).send({ erro: resultado.erro });
    return { apagada: rotaId };
  });

  app.get('/api/clientes', { config: { papeis: ESCRITORIO } }, async (req) => repoDe(req).listarClientes());

  // Só ESTES clientes — a aba Rotas, depois de uma ação, relê os clientes dos
  // pedidos ativos e das rotas abertas (telefone completado, local confirmado
  // em campo, cliente novo da importação), não os ~1.200.
  app.post('/api/clientes/por-ids', { config: { papeis: ESCRITORIO } }, async (req, reply) => {
    const { ids } = (req.body ?? {}) as { ids?: unknown };
    if (!Array.isArray(ids) || ids.length > 1000 || ids.some((id) => typeof id !== 'string' || !ID_DE_CLIENTE.test(id))) {
      return reply.code(400).send({ erro: 'Lista de clientes inválida' });
    }
    return repoDe(req).clientesPorIds([...new Set(ids as string[])]);
  });

  // RF-23: descarta o ponto do cliente e reclassifica pelo endereço atual.
  // Fecha o beco sem saída do pin errado — uma vez `mapeado`, o app do
  // motorista não oferece mais o ajuste (ver refazerPontoDoCliente).
  app.post(
    '/api/clientes/:clienteId/refazer-ponto',
    { config: { papeis: ESCRITORIO } },
    async (req, reply) => {
      const { clienteId } = req.params as { clienteId: string };
      if (!ID_DE_CLIENTE.test(clienteId)) {
        return reply.code(404).send({ erro: 'Cliente não encontrado' });
      }
      const resultado = await refazerPontoDoCliente(repoDe(req), clienteId, geocodificador);
      if (!resultado.ok) return reply.code(resultado.status).send({ erro: resultado.erro });
      return { status: resultado.status };
    },
  );

  // Cliente do romaneio fora da base de revendedoras: a folha só traz nome e
  // endereço, e o Admin Estoque completa o resto (telefone, referência).
  // Corpo vazio = "não tenho mais dados" — tira o cliente da lista.
  app.post('/api/clientes/:clienteId/dados', { config: { papeis: ESCRITORIO } }, async (req, reply) => {
    const { clienteId } = req.params as { clienteId: string };
    if (!ID_DE_CLIENTE.test(clienteId)) return reply.code(404).send({ erro: 'Cliente não encontrado' });
    const resultado = await salvarDadosDoCliente(repoDe(req), clienteId, req.body);
    if (!resultado.ok) return reply.code(resultado.status).send({ erro: resultado.erro });
    return resultado.cliente;
  });

  // O escritório viu o endereço que o motorista achou desatualizado (corrigiu
  // no ERP, ou o ponto da busca é que estava errado): sai da lista.
  app.post(
    '/api/clientes/:clienteId/endereco-conferido',
    { config: { papeis: ESCRITORIO } },
    async (req, reply) => {
      const { clienteId } = req.params as { clienteId: string };
      if (!ID_DE_CLIENTE.test(clienteId)) return reply.code(404).send({ erro: 'Cliente não encontrado' });
      const resultado = await dispensarEnderecoDesatualizado(repoDe(req), clienteId);
      if (!resultado.ok) return reply.code(resultado.status).send({ erro: resultado.erro });
      return { ok: true };
    },
  );

  // Pedido digitado à mão: a linha da folha copiada no painel.
  app.post('/api/pedidos/digitados', { config: { papeis: ESCRITORIO } }, async (req, reply) => {
    const resultado = await importarPedidoDigitado(
      base,
      req.body,
      req.usuario?.uid ?? 'sem-autenticacao',
      cdDe(req),
    );
    if (!resultado.ok) return reply.code(resultado.status).send({ erro: resultado.erro, erros: resultado.erros });
    return resultado.relatorio;
  });

  // Dos clientes da lista de completar (ids separados por vírgula), os que
  // AINDA esperam dados — a tela de Importação refaz a lista com isto.
  app.get('/api/clientes/a-completar', { config: { papeis: ESCRITORIO } }, async (req) => {
    const { ids } = req.query as { ids?: string };
    const lista = String(ids ?? '')
      .split(',')
      .filter((id) => ID_DE_CLIENTE.test(id))
      .slice(0, 200);
    return { ids: await aindaACompletar(repoDe(req), lista) };
  });

  // Quem tem o mesmo nome na base de revendedoras — para o Admin reconhecer a
  // pessoa e trazer o telefone dela, em vez de digitar.
  app.get('/api/clientes/:clienteId/candidatas', { config: { papeis: ESCRITORIO } }, async (req, reply) => {
    const { clienteId } = req.params as { clienteId: string };
    if (!ID_DE_CLIENTE.test(clienteId)) return reply.code(404).send({ erro: 'Cliente não encontrado' });
    const resultado = await candidatasDoCliente(repoDe(req), clienteId);
    if (!resultado.ok) return reply.code(resultado.status).send({ erro: resultado.erro });
    return resultado.candidatas;
  });

  // A base de revendedoras na aba Clientes: só por busca (nome ou código) —
  // a coleção tem 40 mil, e listá-la inteira esgotaria a cota do banco.
  app.get('/api/revendedoras', { config: { papeis: ESCRITORIO } }, async (req) => {
    const { busca } = req.query as { busca?: string };
    return buscarNaBase(repoDe(req), String(busca ?? '').slice(0, 100));
  });
  app.get('/api/revendedoras/total', { config: { papeis: ESCRITORIO } }, async (req) => ({
    total: await repoDe(req).contarRevendedoras(),
  }));

  app.get('/api/cds', { config: { papeis: ESCRITORIO } }, async (req) => repoDe(req).obterCds());

  app.get('/api/usuarios', { config: { papeis: ESCRITORIO } }, async (req) => repoDe(req).listarUsuarios());

  app.get('/api/rotas', { config: { papeis: ESCRITORIO } }, async (req) => repoDe(req).listarRotas());

  /**
   * Última posição dos motoristas nas rotas em execução (seção 11.4). Endpoint
   * próprio, e não embutido em `/api/rotas`: o painel busca isto de tempos em
   * tempos enquanto acompanha o dia, e a lista de rotas é pesada (carrega o
   * array inteiro de paradas de cada uma).
   */
  app.get('/api/posicoes', { config: { papeis: ESCRITORIO } }, async (req) => {
    // Consulta filtrada, e não `listarRotas()` inteiro: o painel bate aqui a
    // cada 20 s enquanto acompanha o dia — ler a coleção de rotas a cada volta
    // esgotaria a cota diária sozinha.
    const emExecucao = await repoDe(req).idsDeRotasEmExecucao();
    return { posicoes: await repoDe(req).posicoesDasRotas(emExecucao) };
  });

  /**
   * Acompanhamento AO VIVO do dia: o que muda enquanto o motorista roda.
   *
   * Existe porque o painel não recarregava as rotas sozinho: quem abrisse a
   * tela de manhã, antes de o motorista começar, ficava com o progresso
   * congelado em "0/12" e sem rastreio — e nada dizia que era preciso clicar
   * em Atualizar. Aqui volta só o que muda (status da rota, status de cada
   * parada e a posição), sem o traçado, que é o campo pesado e não muda nunca.
   */
  app.get('/api/acompanhamento', { config: { papeis: ESCRITORIO } }, async (req) => {
    // A conferência abaixo é manutenção das rotas dos DOIS CDs, e a memória dela
    // é uma só: filtrada pela conta, quem abrisse o painel primeiro marcaria
    // como conferidas as rotas que não viu. Só a RESPOSTA é da conta.
    let abertas = await base.rotasAbertas();
    // Rota FECHADA com parada ainda "em rota" também é conferida — a cada 10
    // min, não a cada volta de 20 s (cota do Firestore). Acontece: o motorista
    // fecha a rota sem sinal e, ao voltar a rede, as confirmações da fila são
    // recusadas (o escritório mexeu na rota no meio) enquanto o fechamento
    // passa. Só conferindo as abertas, essas paradas ficavam presas em "em
    // rota" para sempre — e o escritório dava baixa "não entregue" em
    // mercadoria entregue. O registro de entrega, que vai à parte, está lá.
    // Uma semana para trás: rota de sexta fechada sem sinal e conferida na
    // segunda ficava de fora com 2 dias. Mais que isso não — a consulta lê as
    // rotas inteiras, e a cota diária do Firestore é o limite.
    let conferir = abertas;
    if (Date.now() - fechadasConferidasEm > 10 * 60_000) {
      fechadasConferidasEm = Date.now();
      const desde = diaEmAlagoas(new Date(Date.now() - 7 * 86_400_000));
      // E com "não entregue" do painel: a entrega confirmada sem sinal chega
      // depois da baixa (o celular sincroniza à noite) e tem de entrar.
      const fechadas = (await base.rotasDesde(desde)).filter(
        (r) =>
          r.status === 'concluida' &&
          [...r.paradas, ...(r.excecoes ?? [])].some((p) => p.status === 'em_rota' || naoEntreguePeloPainel(p)),
      );
      fechadasConferidas = new Set(fechadas.map((r) => r.id));
      conferir = [...abertas, ...fechadas];
    }
    // Confirmação do app recusada em bloco (ver rotas/reconciliar.ts). A
    // contagem é agregação (barata); só a rota com sinal é relida e corrigida,
    // e não de novo enquanto o estado for o da última conferência vazia.
    const comFalta = (
      await Promise.all(
        conferir.map(async (r) => {
          const assinatura = await sinalDeConfirmacaoPerdida(
            [...r.paradas, ...(r.excecoes ?? [])],
            () => base.contarEntregasDaRota(r.id),
          );
          return assinatura && conferidaSemFalta.get(r.id) !== assinatura ? { id: r.id, assinatura } : null;
        }),
      )
    ).filter((x): x is { id: string; assinatura: string } => x !== null);
    if (comFalta.length > 0) {
      let aplicou = false;
      for (const { id, assinatura } of comFalta) {
        const r = await reconciliarComEntregas(base, id);
        if (r.ok && r.aplicadas === 0) conferidaSemFalta.set(id, assinatura);
        else aplicou = true;
      }
      if (aplicou) abertas = await base.rotasAbertas();
    }
    // Só as abertas e as fechadas da semana: a lista não cresce com o
    // histórico. Podar a fechada fazia a reconciliação dela (que relê todas
    // as entregas da rota) se repetir a cada 10 min, sem nada a aplicar.
    for (const id of conferidaSemFalta.keys()) {
      if (!abertas.some((r) => r.id === id) && !fechadasConferidas.has(id)) conferidaSemFalta.delete(id);
    }
    const cd = cdDe(req);
    if (cd) abertas = abertas.filter((r) => r.origemCdId === cd);
    const emExecucao = abertas.filter((r) => r.status === 'em_execucao').map((r) => r.id);
    return {
      rotas: abertas.map((r) => ({
        id: r.id,
        status: r.status,
        concluidaEm: r.concluidaEm ?? null,
        paradas: r.paradas.map((p) => ({
          pedidoId: p.pedidoId,
          status: p.status,
          avisadoEm: p.avisadoEm ?? null,
          chegouEm: p.chegouEm ?? null,
          // Sem a marca, a baixa dada noutra aba chegava como confirmação do APP.
          baixaNoPainel: p.baixaNoPainel ?? null,
        })),
        excecoes: (r.excecoes ?? []).map((e) => ({
          pedidoId: e.pedidoId,
          status: e.status,
          baixaNoPainel: e.baixaNoPainel ?? null,
        })),
      })),
      posicoes: await base.posicoesDasRotas(emExecucao),
    };
  });

  // O que a parada NÃO guarda: por que falhou, a que horas e de onde o motorista
  // confirmou. Isso vive só no registro de entrega, e sem este endpoint o
  // Admin Estoque via "insucesso" sem motivo — nada com que ligar para o cliente.
  app.get('/api/rotas/:rotaId/entregas', { config: { papeis: ESCRITORIO } }, async (req, reply) => {
    const { rotaId } = req.params as { rotaId: string };
    // O rotaId vira consulta e, em outros caminhos, caminho de documento: valida
    // antes, como na remoção de rota.
    if (!FORMATO_ROTA_ID.test(rotaId)) return reply.code(400).send({ erro: 'rotaId inválido' });
    return repoDe(req).listarEntregasDaRota(rotaId);
  });

  // RF-13: publicação da rota na ordem final, movendo os pedidos para em_rota.
  app.post('/api/rotas', { config: { papeis: ESCRITORIO } }, async (req, reply) => {
    if (!osrm) {
      return reply.code(503).send({ erro: 'Roteirizador indisponível (OSRM_URL não configurada)' });
    }
    const resultado = await publicarRota(req.body as EntradaPublicacao, repoDe(req), osrm);
    if (!resultado.ok) {
      return reply
        .code(resultado.status)
        .send({ erro: resultado.erro, pendentes: resultado.pendentes });
    }
    return { rotaId: resultado.rotaId, rota: resultado.rota };
  });

  // A observação do rodapé do PDF, trocada no Acompanhamento do dia.
  app.post('/api/rotas/:rotaId/observacao', { config: { papeis: ESCRITORIO } }, async (req, reply) => {
    const { rotaId } = req.params as { rotaId: string };
    if (!FORMATO_ROTA_ID.test(rotaId)) return reply.code(400).send({ erro: 'rotaId inválido' });
    const resultado = await trocarObservacaoDaRota(repoDe(req), rotaId, req.body);
    if (!resultado.ok) return reply.code(resultado.status).send({ erro: resultado.erro });
    return { observacao: resultado.observacao };
  });

  // Baixa pelo painel: a rota saiu em PDF e o Admin Estoque registra, na volta
  // do motorista, o que foi entregue. "Não entregue" devolve o pedido à fila.
  app.post('/api/rotas/:rotaId/baixas', { config: { papeis: ESCRITORIO } }, async (req, reply) => {
    const { rotaId } = req.params as { rotaId: string };
    const corpo = req.body as { baixas?: BaixaPedida[] } | undefined;
    if (!Array.isArray(corpo?.baixas)) {
      return reply.code(400).send({ erro: 'Informe as baixas: [{ pedidoId, resultado }]' });
    }
    // Sem autenticador (dev/CI) não há uid: a baixa ainda precisa de autor.
    const quem = req.usuario?.uid ?? 'sem-autenticacao';
    const resultado = await darBaixa(repoDe(req), rotaId, corpo.baixas, quem);
    if (!resultado.ok) return reply.code(resultado.status).send({ erro: resultado.erro });
    return resultado;
  });

  // Ordem sugerida das paradas que faltam, a partir de onde o motorista ESTÁ
  // (o app usa como visão; a ordem publicada não muda — ver ordem-sugerida.ts).
  // Qualquer papel conhecido: quem chama é o motorista, e o handler confere que
  // a rota é dele.
  // O app chama quando uma confirmação feita offline é recusada ao voltar a
  // rede: o registro de entrega foi aceito, e daqui ele volta para a rota.
  app.post('/api/rotas/:rotaId/reconciliar', { config: { papeis: TODOS } }, async (req, reply) => {
    const { rotaId } = req.params as { rotaId: string };
    if (req.usuario?.papel === 'motorista') {
      const rota = FORMATO_ROTA_ID.test(rotaId) ? await repoDe(req).obterRota(rotaId) : null;
      if (!rota) return reply.code(404).send({ erro: 'Rota não encontrada' });
      if (rota.motoristaId !== req.usuario.uid) return reply.code(403).send({ erro: 'Rota de outro motorista' });
    }
    const r = await reconciliarComEntregas(repoDe(req), rotaId);
    if (!r.ok) return reply.code(r.status).send({ erro: r.erro });
    return { aplicadas: r.aplicadas };
  });

  app.post('/api/rotas/:rotaId/ordem-sugerida', { config: { papeis: TODOS } }, async (req, reply) => {
    if (!osrm) {
      return reply.code(503).send({ erro: 'Roteirizador indisponível (OSRM_URL não configurada)' });
    }
    const { rotaId } = req.params as { rotaId: string };
    const corpo = (req.body ?? {}) as { origem?: { lat: number; lng: number } };
    const resultado = await sugerirOrdemDeParadas(
      { rotaId, origem: corpo.origem, uid: req.usuario?.uid ?? null },
      repoDe(req),
      osrm,
    );
    if (!resultado.ok) return reply.code(resultado.status).send({ erro: resultado.erro });
    return { ordem: resultado.ordem };
  });

  // Traçado novo da posição atual até a parada em curso (seção 11.6): o app
  // detecta o desvio sozinho (geometria, offline) e pede isto quando há sinal.
  // O destino vem do servidor — o corpo manda só onde o motorista está.
  app.post('/api/rotas/:rotaId/rerota', { config: { papeis: TODOS } }, async (req, reply) => {
    if (!osrm) {
      return reply.code(503).send({ erro: 'Roteirizador indisponível (OSRM_URL não configurada)' });
    }
    const { rotaId } = req.params as { rotaId: string };
    const corpo = (req.body ?? {}) as { origem?: { lat: number; lng: number }; pedidoId?: string };
    const resultado = await recalcularTracado(
      { rotaId, pedidoId: corpo.pedidoId ?? '', origem: corpo.origem, uid: req.usuario?.uid ?? null },
      repoDe(req),
      osrm,
    );
    if (!resultado.ok) return reply.code(resultado.status).send({ erro: resultado.erro });
    return resultado;
  });

  // RF-25: produtividade por motorista na janela pedida. Calculado aqui e não
  // no painel: os registros de entrega carregam posição GPS, e somar no
  // navegador exigiria despejar tudo isso no browser sem necessidade.
  app.get('/api/produtividade', { config: { papeis: ESCRITORIO } }, async (req, reply) => {
    const { desde, ate } = req.query as { desde?: string; ate?: string };
    // Confere a janela ANTES de ler quatro coleções inteiras: data errada
    // devolvia 400 depois de queimar a cota do dia à toa.
    const invalida = validarJanela(desde ?? '', ate ?? '');
    if (invalida) return reply.code(400).send({ erro: invalida.erro });
    const [rotas, entregas, clientes, trilhas] = await Promise.all([
      repoDe(req).listarRotas(),
      repoDe(req).listarEntregas(),
      repoDe(req).listarClientes(),
      repoDe(req).listarTrilhas(),
    ]);
    const resultado = calcularProdutividade(
      { desde: desde ?? '', ate: ate ?? '' },
      { rotas, entregas, clientes, trilhas },
    );
    if (!resultado.ok) return reply.code(resultado.status).send({ erro: resultado.erro });
    return resultado.relatorio;
  });

  app.get('/api/trilhas', { config: { papeis: ESCRITORIO } }, async (req) => repoDe(req).listarTrilhas());

  // RF-08 (seção 11.2): pós-processa as trilhas brutas que o campo sincronizou.
  // Idempotente e barato quando não há pendências — o app do motorista chama
  // ao religar a rede e o painel pode chamar quando quiser.
  //
  // Chamadas simultâneas compartilham a MESMA execução: o evento `online` do
  // app e o `.then` do sync da bruta disparam juntos, e duas execuções
  // concorrentes processariam a mesma bruta duas vezes (duas trilhas ativas
  // para o mesmo cliente). Vale para uma instância — o plano atual do Render.
  // Qualquer usuário PROVISIONADO (o motorista dispara ao religar a rede).
  // Exige um papel conhecido — barra token sem papel (ex.: conta de signup
  // avulso, caso o projeto Firebase permita), que não deveria existir.
  let processamentoEmAndamento: Promise<RelatorioProcessamento> | null = null;
  app.post('/api/trilhas/processar', { config: { papeis: TODOS } }, async (req, reply) => {
    if (!osrm) {
      return reply.code(503).send({ erro: 'Roteirizador indisponível (OSRM_URL não configurada)' });
    }
    processamentoEmAndamento ??= processarTrilhasBrutas(base, osrm).finally(() => {
      processamentoEmAndamento = null;
    });
    // Processa as dos dois CDs, seja quem for que chamou; o item a item, com o
    // cliente de cada trilha, não vai para a conta de um CD só.
    const feito = await processamentoEmAndamento;
    return cdDe(req) ? { ...feito, itens: [] } : feito;
  });

  // RF-11: prévia de rota — ordem otimizada, traçado e estimativas via OSRM.
  /**
   * Sugestão de agrupamento geográfico dos pedidos prontos de um CD — o passo
   * ANTES de otimizar a ordem. O `/trip` responde "em que ordem visitar estes
   * N"; alguém precisa escolher QUAIS são os N, e no olho isso só funciona com
   * meia dúzia de pedidos. Não grava nada: devolve grupos, e o operador
   * seleciona o que quiser montar.
   */
  app.get('/api/rotas/agrupamento', { config: { papeis: ESCRITORIO } }, async (req) => {
    const { cdId } = req.query as { cdId?: string };
    const [pedidos, clientes, cds] = await Promise.all([
      repoDe(req).listarPedidos(),
      repoDe(req).listarClientes(),
      repoDe(req).obterCds(),
    ]);
    const porCliente = new Map(clientes.map((c) => [c.id, c]));
    const pontos = [];
    for (const pedido of pedidos) {
      if (pedido.status !== 'pronto_para_rota') continue;
      // Pedido de outro CD não entra: misturar galpões numa rota é erro de
      // seleção que a montagem já barra — sugerir isso seria oferecer o erro.
      if (cdId && pedido.cdId && pedido.cdId !== cdId) continue;
      const cliente = porCliente.get(pedido.clienteId);
      // Override de entrega (8.4) manda sobre o cadastro, como na coleta.
      const coordenada =
        pedido.usarEnderecoEntrega === true
          ? (pedido.coordenadaEntrega ?? null)
          : (cliente?.coordenada ?? null);
      const municipio =
        pedido.usarEnderecoEntrega === true && pedido.enderecoEntrega
          ? pedido.enderecoEntrega.municipio
          : (cliente?.enderecoFiscal.municipio ?? '');
      if (!coordenada) continue;
      pontos.push({ id: pedido.id, coordenada, municipio });
    }

    const origem = cdId ? (cds[cdId]?.coordenada ?? null) : null;
    const grupos = agruparPorRegiao(pontos, { origem });
    return { grupos, totalProntos: pontos.length };
  });

  app.post('/api/rotas/previa', { config: { papeis: ESCRITORIO } }, async (req, reply) => {
    if (!osrm) {
      return reply.code(503).send({ erro: 'Roteirizador indisponível (OSRM_URL não configurada)' });
    }
    const resultado = await previaDeRota(req.body as EntradaPrevia, repoDe(req), osrm);
    if (!resultado.ok) {
      return reply
        .code(resultado.status)
        .send({ erro: resultado.erro, pendentes: resultado.pendentes });
    }
    return resultado.previa;
  });

  /**
   * 500 sem detalhe interno: o tratador padrão do Fastify devolvia o `message`
   * do erro, que no Firestore traz o caminho do documento. O detalhe vai para
   * o log; quem chamou recebe só que deu errado. 4xx (validação do próprio
   * Fastify, corpo malformado) seguem com a mensagem, que é útil e não vaza.
   */
  app.setErrorHandler((erro: { statusCode?: number; message?: string; code?: string }, req, reply) => {
    const codigo = erro.statusCode;
    const status = codigo && codigo >= 400 && codigo < 500 ? codigo : 500;
    if (status >= 500) {
      req.log.error(erro);
      return reply.code(500).send({ erro: 'Erro interno no servidor — tente de novo. Se repetir, avise o suporte.' });
    }
    // As recusas do próprio Fastify chegavam em inglês ("Body is not valid
    // JSON…") na tela do operador.
    const traduzida = erro.code ? MENSAGENS_DO_FASTIFY[erro.code] : undefined;
    return reply.code(status).send({ erro: traduzida ?? erro.message ?? 'Requisição inválida' });
  });

  return app;
}
