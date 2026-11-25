import {
  collection,
  doc,
  getDocFromServer,
  setDoc,
  updateDoc,
  waitForPendingWrites,
  writeBatch,
} from 'firebase/firestore';
import type { ExcecaoRota, GeoPonto, LeituraDoLocal, ParadaRota, ResultadoEntrega, Rota } from '@rota/shared';
import { db } from './firebase';
import { descartarComprovanteGuardado } from './servicoFotos';
import {
  falhasDasEnviadas,
  podarEnviadas,
  type ConfirmacaoEnviada,
  type FalhaDeSincronizacao,
  type TipoDeFalha,
} from './falhaSync';
import { aplicarRemendosNaRota, anotarRemendo, type CamposDeCampo, type Remendo } from './remendos';
import { montarEntrega, resultadoNaRota, PRECISAO_MAXIMA_CONFIRMACAO_M } from './registroEntrega';

export { PRECISAO_MAXIMA_CONFIRMACAO_M };

/**
 * O que foi gravado em cada rota e ainda não voltou no snapshot (ver
 * `remendos.ts`). Toda escrita de `paradas` parte de `paradasEfetivas`, nunca
 * do array cru da tela.
 */
const remendosPorRota = new Map<string, Map<string, Remendo>>();

/**
 * Escrita recusada pelo servidor ao voltar a rede. O caso real: o escritório
 * tirou um pedido da rota (cancelado no ERP) enquanto o motorista estava sem
 * sinal, e as rules recusam o array de paradas com o tamanho antigo — a
 * confirmação voltava para "a entregar" com um `console.error` e mais nada.
 * Quem ouve (o App) avisa o motorista; o que dizer de cada tipo e quando a
 * faixa sai mora em `falhaSync.ts`.
 */
const ouvintesDeFalha = new Set<(f: FalhaDeSincronizacao) => void>();
export function aoFalharSincronizacao(ouvinte: (f: FalhaDeSincronizacao) => void): () => void {
  ouvintesDeFalha.add(ouvinte);
  return () => ouvintesDeFalha.delete(ouvinte);
}
function falhou(rotaId: string, tipo: TipoDeFalha, erro: unknown): void {
  console.error(`Falha na sincronização (${tipo})`, erro);
  // Escrita de paradas recusada: o cache local voltou ao que o servidor tem, e
  // um remendo dela reaplicaria por cima, na próxima escrita, o que foi recusado.
  if (tipo !== 'registro') remendosPorRota.delete(rotaId);
  for (const ouvinte of ouvintesDeFalha) ouvinte({ rotaId, tipo });
}

const CHAVE_ENVIADAS = 'sync:confirmacoesEnviadas';

function lerEnviadas(): ConfirmacaoEnviada[] {
  try {
    const lista = JSON.parse(localStorage.getItem(CHAVE_ENVIADAS) ?? '[]') as unknown;
    return Array.isArray(lista)
      ? lista.filter(
          (e): e is ConfirmacaoEnviada =>
            !!e && typeof e.rotaId === 'string' && typeof e.pedidoId === 'string' && typeof e.em === 'number',
        )
      : [];
  } catch {
    return [];
  }
}

function gravarEnviadas(lista: ConfirmacaoEnviada[]): void {
  try {
    localStorage.setItem(CHAVE_ENVIADAS, JSON.stringify(podarEnviadas(lista, Date.now())));
  } catch {
    // Sem armazenamento, sobra o aviso pelo `.catch` enquanto a página viver.
  }
}

const mesma = (a: ConfirmacaoEnviada, b: ConfirmacaoEnviada) =>
  a.rotaId === b.rotaId && a.pedidoId === b.pedidoId && a.em === b.em;

function esquecerEnviada(e: ConfirmacaoEnviada): void {
  gravarEnviadas(lerEnviadas().filter((x) => !mesma(x, e)));
}

/**
 * Confere, contra a rota NO SERVIDOR, as confirmações que este aparelho mandou
 * e que nenhuma página viva acompanhou (ver `falhasDasEnviadas`). Espera a
 * fila esvaziar — sem rede, espera a rede. Recusa achada vira a mesma faixa (e
 * a mesma conferência na API) do `.catch` da escrita.
 */
export async function conferirConfirmacoesEnviadas(): Promise<void> {
  const ate = Date.now();
  try {
    await waitForPendingWrites(db);
  } catch {
    return;
  }
  const enviadas = lerEnviadas().filter((e) => e.em <= ate);
  if (enviadas.length === 0) return;
  const porRota = new Map<string, ConfirmacaoEnviada[]>();
  for (const e of enviadas) porRota.set(e.rotaId, [...(porRota.get(e.rotaId) ?? []), e]);
  const conferidas: ConfirmacaoEnviada[] = [];
  for (const [rotaId, daRota] of porRota) {
    let rota: Rota | null;
    try {
      const snap = await getDocFromServer(doc(db, 'rotas', rotaId));
      rota = snap.exists() ? (snap.data() as Rota) : null;
    } catch (erro) {
      // Rota apagada: as rules negam a leitura de doc que não existe (não há
      // `motoristaId` a conferir). Outro erro (rede): confere na próxima vez.
      if ((erro as { code?: string })?.code !== 'permission-denied') continue;
      rota = null;
    }
    for (const tipo of falhasDasEnviadas(daRota, rota)) {
      falhou(rotaId, tipo, new Error('recusada pelo servidor — vista na conferência da fila'));
    }
    conferidas.push(...daRota);
  }
  // Relida: confirmações novas podem ter entrado durante as esperas.
  gravarEnviadas(lerEnviadas().filter((e) => !conferidas.some((c) => mesma(c, e))));
}

/**
 * As paradas da rota como o app as gravou por último. É daqui que sai toda
 * escrita do array — e a checagem "esta parada já foi resolvida?", que no
 * array cru da tela ainda não enxerga a confirmação de milissegundos atrás.
 */
export function paradasEfetivas(rota: { id: string } & Pick<Rota, 'paradas' | 'excecoes'>): ParadaRota[] {
  return efetivasDaRota(rota).paradas;
}

/** Paradas E exceções como o app as gravou por último (ver `paradasEfetivas`). */
export function efetivasDaRota(rota: { id: string } & Pick<Rota, 'paradas' | 'excecoes'>): {
  paradas: ParadaRota[];
  excecoes: ExcecaoRota[];
} {
  const { paradas, excecoes, restantes } = aplicarRemendosNaRota(
    rota.paradas,
    rota.excecoes ?? [],
    remendosPorRota.get(rota.id) ?? new Map(),
    Date.now(),
  );
  if (restantes.size > 0) remendosPorRota.set(rota.id, restantes);
  else remendosPorRota.delete(rota.id);
  return { paradas, excecoes };
}

/**
 * A versão do painel que esta cópia da rota viu, para ir JUNTO de toda escrita
 * das paradas. Não muda nada no servidor quando bate; quando o servidor já
 * avançou (baixa, remoção), a escrita "muda" o campo e as rules a recusam —
 * era a escrita velha da fila offline regravando as paradas por cima da baixa.
 * Rota antiga sem o campo: não manda nada (as rules recusariam o campo novo).
 */
function versaoVista(rota: Pick<Rota, 'versaoPainel'>): { versaoPainel?: number } {
  return rota.versaoPainel !== undefined ? { versaoPainel: rota.versaoPainel } : {};
}

function anotar(rotaId: string, pedidoId: string, campos: CamposDeCampo): void {
  remendosPorRota.set(rotaId, anotarRemendo(remendosPorRota.get(rotaId) ?? new Map(), pedidoId, campos, Date.now()));
}

/**
 * Id do registro de entrega, gerado no aparelho ANTES de confirmar: o caminho
 * do comprovante leva este id, e a foto é guardada com ele antes do registro
 * nascer — o registro é imutável e não aceitaria o caminho depois.
 */
export function novoIdDeEntrega(): string {
  return doc(collection(db, 'entregas')).id;
}

/**
 * Confirmação em campo (RF-18): um toque registra a entrega (ou o insucesso
 * com motivo), com timestamp e posição GPS. As escritas vão para a fila
 * offline do Firestore (Fluxo 5) — funcionam sem rede e sincronizam sozinhas;
 * a tela reage na hora pelo cache local.
 *
 * TUDO no mesmo tick, sem espera no meio: o lote rota+pedido e o registro de
 * entrega. O registro esperava o GPS DEPOIS do lote (até 8 s), e o Android
 * matava o app ao abrir o WhatsApp do recibo — que o motorista toca logo que o
 * card vira "Entregue". O registro imutável (GPS, quem recebeu, caminho do
 * comprovante) nunca nascia, e a foto subia órfã. Quem chama traz a posição
 * já lida (a guarda de distância lê o GPS; o destino "a mapear" usa a leitura
 * que a tela já tem).
 *
 * O registro fica FORA do lote de propósito: quando o escritório muda a rota
 * com o motorista sem sinal, o lote é recusado inteiro, e é o registro aceito
 * que a API usa para devolver a confirmação à rota (`reconciliar`).
 */
export function registrarResultado(
  rota: { id: string } & Rota,
  pedidoId: string,
  resultado: ResultadoEntrega,
  uid: string,
  registro: {
    entregaId: string;
    posicao: GeoPonto | null;
    recebidoPor?: string | null;
    /** A foto do comprovante está GUARDADA na fila do aparelho. */
    fotoGuardada: boolean;
  },
): void {
  const efetivas = efetivasDaRota(rota);
  const parada = [...efetivas.paradas, ...efetivas.excecoes].find((p) => p.pedidoId === pedidoId);
  if (!parada) return;
  const confirmadaEm = new Date().toISOString();
  const aplicado = resultadoNaRota(
    efetivas.paradas,
    efetivas.excecoes,
    pedidoId,
    resultado,
    registro.recebidoPor,
    confirmadaEm,
  );
  if (!aplicado) return;
  const { paradas, excecoes, naExcecao, statusRota, statusPedido, campos } = aplicado;
  anotar(rota.id, pedidoId, campos);

  const batch = writeBatch(db);
  batch.update(doc(db, 'rotas', rota.id), {
    paradas,
    // Só quando a confirmada é uma exceção: o resto das escritas continua
    // passando também pelas rules antigas, que não conhecem o campo.
    ...(naExcecao ? { excecoes } : {}),
    status: statusRota,
    concluidaEm: statusRota === 'concluida' ? confirmadaEm : null,
    ...versaoVista(rota),
  });
  batch.update(doc(db, 'pedidos', pedidoId), { status: statusPedido });
  // Guardada até o servidor responder: se a página morrer antes (WhatsApp do
  // recibo), a conferência da próxima abertura é que avisa da recusa.
  const enviada: ConfirmacaoEnviada = {
    rotaId: rota.id,
    pedidoId,
    em: Date.now(),
    resultado: resultado === 'entregue' ? 'entregue' : 'insucesso',
  };
  gravarEnviadas([...lerEnviadas(), enviada]);
  batch.commit().then(
    () => esquecerEnviada(enviada),
    (erro) => {
      esquecerEnviada(enviada);
      falhou(rota.id, 'confirmacao', erro);
    },
  );

  const entrega = montarEntrega({
    entregaId: registro.entregaId,
    pedidoId,
    rotaId: rota.id,
    clienteId: parada.clienteId,
    resultado,
    confirmadaEm,
    posicao: registro.posicao,
    uid,
    recebidoPor: registro.recebidoPor,
    fotoGuardada: registro.fotoGuardada,
  });
  // Recusado = o pedido saiu da rota ou foi apagado no escritório. Antes só ia
  // para o console, e a faixa dizia ao motorista que "o registro ficou guardado".
  // A foto sai da fila junto: sem registro que aponte para ela, subia órfã e
  // imutável para o bucket (se ainda não subiu — a fila pode ter sido mais rápida).
  setDoc(doc(db, 'entregas', registro.entregaId), entrega).catch((erro) => {
    if (registro.fotoGuardada) void descartarComprovanteGuardado(registro.entregaId);
    falhou(rota.id, 'registro', erro);
  });
  navigator.vibrate?.(120);
}

/** Grava campos de UMA parada a partir das paradas efetivas, pela fila offline. */
function gravarCamposDaParada(
  rota: { id: string } & Rota,
  pedidoId: string,
  campos: CamposDeCampo,
  tipo: TipoDeFalha,
): void {
  const efetivas = efetivasDaRota(rota);
  const naExcecao =
    !efetivas.paradas.some((p) => p.pedidoId === pedidoId) &&
    efetivas.excecoes.some((e) => e.pedidoId === pedidoId);
  const dados = naExcecao
    ? { excecoes: efetivas.excecoes.map((e) => (e.pedidoId === pedidoId ? { ...e, ...campos } : e)) }
    : { paradas: efetivas.paradas.map((p) => (p.pedidoId === pedidoId ? { ...p, ...campos } : p)) };
  anotar(rota.id, pedidoId, campos);
  updateDoc(doc(db, 'rotas', rota.id), { ...dados, ...versaoVista(rota) }).catch((erro) =>
    falhou(rota.id, tipo, erro),
  );
}

/**
 * Grava a chegada detectada na parada (seção 11.9). Mesma mecânica do aviso:
 * escreve o array de paradas a partir das paradas efetivas, pela fila offline.
 * Idempotente por fora: quem já tem `chegouEm` não é reescrito — a PRIMEIRA
 * chegada é a que vale, senão reabrir a navegação na porta moveria o tempo.
 */
export function registrarChegada(rota: { id: string } & Rota, pedidoId: string): void {
  if (paradasEfetivas(rota).find((p) => p.pedidoId === pedidoId)?.chegouEm) return;
  gravarCamposDaParada(rota, pedidoId, { chegouEm: new Date().toISOString() }, 'chegada');
}

/**
 * Marca na parada que o RECIBO da entrega foi mandado ao cliente. Mesma
 * mecânica do aviso de chegada, e pelo mesmo motivo: `entregas` é imutável, e
 * o recibo é mandado depois de confirmar.
 */
export function registrarRecibo(rota: { id: string } & Rota, pedidoId: string): void {
  gravarCamposDaParada(rota, pedidoId, { reciboEnviadoEm: new Date().toISOString() }, 'recibo');
}

/**
 * Marca na parada que o cliente foi avisado (seção 11.8). O WhatsApp não
 * devolve nada ao app, então este registro é o único rastro: diante de um
 * "ausente", o Admin Estoque vê se o cliente tinha sido avisado.
 */
export function registrarAviso(rota: { id: string } & Rota, pedidoId: string): void {
  gravarCamposDaParada(rota, pedidoId, { avisadoEm: new Date().toISOString() }, 'aviso');
}

/**
 * Fecha a rota por decisão do motorista — não só quando a última parada é
 * confirmada. Quem sabe que o dia acabou é ele: deu a hora, o tempo fechou, a
 * estrada do povoado alagou. Paradas não resolvidas ficam como estão, e o
 * Admin Estoque vê no acompanhamento.
 *
 * Vai pela fila offline como o resto: fechar a rota sem sinal, no fim da linha,
 * é o caso NORMAL aqui, não a exceção.
 */
export function fecharRota(rota: { id: string } & Pick<Rota, 'versaoPainel'>): void {
  // Com a versão que viu, como toda escrita de paradas: fechar sem sinal depois
  // de confirmações que o servidor vai recusar (o escritório mexeu na rota no
  // meio) deixava a rota FECHADA com paradas presas em "em rota" — e rota
  // fechada sai da conferência do acompanhamento. Recusado o fechamento, ela
  // continua aberta e a reconciliação devolve as confirmações.
  updateDoc(doc(db, 'rotas', rota.id), {
    status: 'concluida',
    concluidaEm: new Date().toISOString(),
    ...versaoVista(rota),
  }).catch((erro) => console.error('Falha ao fechar a rota', erro));
}

/**
 * Desfaz o fechamento. Existe porque a alternativa é um beco: fechada por
 * engano com paradas por entregar, o motorista não teria como voltar a
 * entregá-las — e as regras já permitem `em_execucao`.
 */
export function reabrirRota(rota: { id: string } & Pick<Rota, 'versaoPainel'>): void {
  updateDoc(doc(db, 'rotas', rota.id), { status: 'em_execucao', concluidaEm: null, ...versaoVista(rota) }).catch(
    (erro) => console.error('Falha ao reabrir a rota', erro),
  );
}

/**
 * Posição de agora, melhor esforço: null quando o GPS falha ou demora — quem
 * chama decide o que fazer sem posição. É a leitura da guarda de distância, e
 * a mesma vai para o registro de entrega (sem segunda espera).
 */
export async function posicaoAtual(): Promise<GeoPonto | null> {
  return posicaoDaLeitura(await leituraAtual());
}

/**
 * A leitura como posição de REGISTRO. Leitura imprecisa é "sem posição": ela
 * gerava o falso "você está a 1,8 km do ponto" na guarda e ia para o registro
 * de entrega, onde o painel a mostra como prova ("ausente a 3 km da porta").
 * As rules só guardam lat/lng — a precisão não teria onde ficar.
 */
export function posicaoDaLeitura(leitura: LeituraDoLocal | null): GeoPonto | null {
  return leitura && leitura.precisaoM <= PRECISAO_MAXIMA_CONFIRMACAO_M
    ? { lat: leitura.lat, lng: leitura.lng }
    : null;
}

/**
 * Leitura de agora COM a precisão e a hora — quem decide se ela marca o local
 * da cliente precisa das duas (`decidirLocalDaEntrega`). `maximumAge` curto:
 * uma leitura de 30 s atrás, com o caminhão andando, é de outra rua.
 */
export function leituraAtual(): Promise<LeituraDoLocal | null> {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (p) =>
        resolve({
          lat: p.coords.latitude,
          lng: p.coords.longitude,
          precisaoM: p.coords.accuracy,
          t: p.timestamp,
        }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 10000 },
    );
  });
}
