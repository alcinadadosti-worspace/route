import { getDownloadURL, ref, uploadBytes } from 'firebase/storage';
import { doc, updateDoc } from 'firebase/firestore';
import { db, storage } from './firebase';
import { atualizarFilaDeFotos, textoDoErroDeEnvio } from './filaDeFotos';

/**
 * Fotos de referência do local (RF-21) — a exceção da estratégia offline
 * (seção 12): upload ao Storage não tem fila nativa como o Firestore, então a
 * imagem espera no OPFS numa fila própria com retry, e o cliente só recebe
 * `fotoReferenciaPath` quando o upload conclui. Nome do arquivo na fila =
 * clienteId (uma foto de referência por cliente; a mais nova vence).
 */

const PASTA_FILA = 'fila-fotos';
/**
 * Fila separada para o COMPROVANTE de entrega. Não dá para reusar a do dossiê:
 * lá o nome do arquivo é o clienteId e a foto mais nova substitui a anterior
 * (uma referência por local); aqui cada entrega tem a sua e nada substitui
 * nada — comprovante que se troca não prova.
 */
const PASTA_COMPROVANTES = 'fila-comprovantes';
const LADO_MAXIMO = 1280;

/**
 * Toda operação na fila entra numa cadeia única: sem ela, o `online` podia
 * disparar o upload no meio de uma escrita ainda aberta (o OPFS só troca o
 * conteúdo no close) e subir um arquivo vazio — apagando a foto real da fila.
 */
/**
 * DUAS filas: gravar no aparelho (rápido) e subir para o Storage (lento — o
 * `uploadBytes` re-tenta por até 10 min com sinal "de mentira"). Numa fila só,
 * a foto do comprovante esperava os uploads do dossiê terminarem, só na
 * memória: o Android matava o PWA ao abrir o WhatsApp do recibo e a foto se
 * perdia, com o registro de entrega apontando para um arquivo que não existiria.
 */
function fila() {
  let cadeia: Promise<unknown> = Promise.resolve();
  return function serializar<T>(operacao: () => Promise<T>): Promise<T> {
    const proxima = cadeia.then(operacao, operacao);
    cadeia = proxima.catch(() => {});
    return proxima;
  };
}
const gravarNoAparelho = fila();
const serializar = fila();

/** Envios em curso: as duas filas podem estar pedidas ao mesmo tempo. */
let envios = 0;
function enviar(operacao: () => Promise<void>): Promise<void> {
  envios += 1;
  atualizarFilaDeFotos({ enviando: true });
  return serializar(operacao).finally(() => {
    envios -= 1;
    atualizarFilaDeFotos({ enviando: envios > 0 });
  });
}

/**
 * Conta o que espera no aparelho, para a tela dizer. Na cadeia da GRAVAÇÃO:
 * contar no meio de uma escrita daria número velho. Nunca chamar (esperando)
 * de dentro de uma operação dessa cadeia — ela esperaria a si mesma.
 */
export function contarFilaDeFotos(): Promise<void> {
  return gravarNoAparelho(async () => {
    const [fachadas, comprovantes] = [
      await nomesNaFila(await pastaFila()),
      await nomesNaFila(await pasta(PASTA_COMPROVANTES)),
    ];
    atualizarFilaDeFotos({
      fachadas: fachadas.map((n) => n.slice(0, -'.jpg'.length)),
      comprovantes: comprovantes.length,
      ...(fachadas.length === 0 ? { erroFachada: null } : {}),
      ...(comprovantes.length === 0 ? { erroComprovante: null } : {}),
    });
  }).catch(() => {
    // Aparelho sem OPFS: não há fila a mostrar; quem guarda a foto avisa.
  });
}

/** Reduz a foto da câmera (vários MB) para o tamanho de referência (~100 KB). */
export async function redimensionarFoto(arquivo: Blob): Promise<Blob> {
  const imagem = await createImageBitmap(arquivo);
  const escala = Math.min(1, LADO_MAXIMO / Math.max(imagem.width, imagem.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(imagem.width * escala);
  canvas.height = Math.round(imagem.height * escala);
  canvas.getContext('2d')!.drawImage(imagem, 0, 0, canvas.width, canvas.height);
  imagem.close();
  return await new Promise((resolver, rejeitar) =>
    canvas.toBlob(
      (blob) => (blob ? resolver(blob) : rejeitar(new Error('Falha ao gerar JPEG'))),
      'image/jpeg',
      0.75,
    ),
  );
}

export function enfileirarFoto(clienteId: string, foto: Blob): Promise<void> {
  return gravarNoAparelho(async () => {
    const pasta = await pastaFila();
    const arquivo = await pasta.getFileHandle(`${clienteId}.jpg`, { create: true });
    const escrita = await arquivo.createWritable();
    await escrita.write(foto);
    await escrita.close();
  }).then(async () => {
    // Conta ANTES de a tela dizer "guardada": é por esta contagem que ela sabe
    // se a foto ainda espera ou já subiu.
    await contarFilaDeFotos();
    void processarFilaFotos();
  });
}

/** Sobe o que estiver na fila — chamado ao enfileirar, ao abrir o app e ao voltar a rede. */
export function processarFilaFotos(): Promise<void> {
  if (!navigator.onLine) return contarFilaDeFotos();
  return enviar(async () => {
    const pasta = await pastaFila();
    const nomes = await nomesNaFila(pasta);
    let falha: string | null = null;
    for (const nome of nomes) {
      const clienteId = nome.slice(0, -'.jpg'.length);
      const caminho = `clientes/${clienteId}/referencia.jpg`;
      try {
        const arquivo = await pasta.getFileHandle(nome);
        const foto = await arquivo.getFile();
        await uploadBytes(ref(storage, caminho), foto, { contentType: 'image/jpeg' });
        // O ponteiro no cliente vai pela fila offline do Firestore (persistida em
        // IndexedDB, sobrevive a recarga) e NÃO é esperado aqui: `updateDoc` só
        // resolve com o ack do SERVIDOR, então perder o sinal entre o upload e o
        // ack deixaria esta promessa pendente para sempre — e, como toda a fila
        // roda numa cadeia única, travaria também as fotos seguintes, que nem
        // chegariam ao OPFS. É o mesmo padrão do pin e das observações.
        void updateDoc(doc(db, 'clientes', clienteId), { fotoReferenciaPath: caminho }).catch(
          (erro) => {
            console.error('Falha ao apontar a foto no cliente', erro);
            // Subiu, mas ninguém a acha: o painel procura pelo ponteiro.
            atualizarFilaDeFotos({ erroFachada: textoDoErroDeEnvio(erro) });
          },
        );
        // Com as filas separadas, uma foto NOVA do mesmo cliente pode ter sido
        // gravada durante o envio da anterior: só apaga se é a mesma que subiu.
        const agora = await (await pasta.getFileHandle(nome)).getFile();
        if (agora.lastModified === foto.lastModified) await pasta.removeEntry(nome);
      } catch (erro) {
        // Sem rede de verdade, Storage ainda não provisionado, etc.:
        // a foto continua na fila para a próxima tentativa — e a tela diz por quê.
        console.error('Falha ao enviar a foto da fachada', erro);
        falha = textoDoErroDeEnvio(erro);
      }
      await contarFilaDeFotos();
    }
    if (nomes.length > 0) atualizarFilaDeFotos({ erroFachada: falha });
  });
}

/**
 * Guarda no aparelho o comprovante de UMA entrega (nome do arquivo = entregaId)
 * e só isso — quem sobe é `processarFilaComprovantes`. A confirmação ESPERA
 * esta gravação: o registro de entrega é imutável, e só pode levar o caminho
 * da foto se ela estiver de fato na fila. Antes a gravação era disparada sem
 * espera, e uma falha do OPFS (aparelho cheio, navegação privada) deixava o
 * registro apontando para uma foto que nunca ia existir, sem aviso nenhum.
 */
export function guardarComprovante(entregaId: string, foto: Blob): Promise<void> {
  return gravarNoAparelho(async () => {
    const dir = await pasta(PASTA_COMPROVANTES);
    const arquivo = await dir.getFileHandle(`${entregaId}.jpg`, { create: true });
    const escrita = await arquivo.createWritable();
    await escrita.write(foto);
    await escrita.close();
    // Sem esperar: a confirmação da entrega está parada nesta gravação.
    void contarFilaDeFotos();
  });
}

/**
 * Tira da fila um comprovante que não vai ter registro: a confirmação foi
 * cancelada na guarda de distância, ou a gravação estourou o prazo e a entrega
 * seguiu sem foto. Sem isto a foto subia órfã. Na mesma cadeia da gravação,
 * então roda depois dela mesmo que ela termine tarde.
 */
export function descartarComprovanteGuardado(entregaId: string): Promise<void> {
  return gravarNoAparelho(async () => {
    const dir = await pasta(PASTA_COMPROVANTES);
    await dir.removeEntry(`${entregaId}.jpg`).catch(() => {});
    void contarFilaDeFotos();
  }).catch(() => {});
}

/**
 * Sobe os comprovantes pendentes. Diferente do dossiê, aqui NÃO há doc a
 * atualizar depois: o caminho já foi gravado no registro de entrega no momento
 * da confirmação (o registro é imutável). Subir o arquivo é tudo.
 */
export function processarFilaComprovantes(): Promise<void> {
  if (!navigator.onLine) return contarFilaDeFotos();
  return enviar(async () => {
    const dir = await pasta(PASTA_COMPROVANTES);
    const nomes = await nomesNaFila(dir);
    let falha: string | null = null;
    for (const nome of nomes) {
      const entregaId = nome.slice(0, -'.jpg'.length);
      const destino = ref(storage, `entregas/${entregaId}/comprovante.jpg`);
      try {
        const arquivo = await dir.getFileHandle(nome);
        const foto = await arquivo.getFile();
        await uploadBytes(destino, foto, { contentType: 'image/jpeg' });
        await dir.removeEntry(nome);
      } catch (erro) {
        // O comprovante é imutável no Storage (`create` sim, sobrescrever não).
        // Então uma falha aqui tem dois significados opostos: ou não subiu, ou
        // JÁ subiu antes e a remoção local é que falhou. Sem distinguir, o
        // segundo caso ficaria tentando para sempre a cada abertura do app.
        try {
          await getDownloadURL(destino);
          await dir.removeEntry(nome);
        } catch {
          // Não está lá: continua na fila, que é o certo. Quem explica é a
          // falha do ENVIO, não a desta consulta.
          console.error('Falha ao enviar o comprovante', erro);
          falha = textoDoErroDeEnvio(erro);
        }
      }
      await contarFilaDeFotos();
    }
    if (nomes.length > 0) atualizarFilaDeFotos({ erroComprovante: falha });
  });
}

/**
 * Nomes primeiro, remoção depois: apagar entradas durante a iteração do
 * diretório não tem comportamento garantido no OPFS.
 */
async function nomesNaFila(dir: FileSystemDirectoryHandle): Promise<string[]> {
  const nomes: string[] = [];
  for await (const item of valores(dir)) {
    if (item.kind === 'file' && item.name.endsWith('.jpg')) nomes.push(item.name);
  }
  return nomes;
}

async function pastaFila(): Promise<FileSystemDirectoryHandle> {
  return pasta(PASTA_FILA);
}

async function pasta(nome: string): Promise<FileSystemDirectoryHandle> {
  const raiz = await navigator.storage.getDirectory();
  return raiz.getDirectoryHandle(nome, { create: true });
}

/** `FileSystemDirectoryHandle.values()` ainda não está no lib.dom do TS. */
function valores(pasta: FileSystemDirectoryHandle): AsyncIterableIterator<FileSystemHandle> {
  return (
    pasta as FileSystemDirectoryHandle & {
      values(): AsyncIterableIterator<FileSystemHandle>;
    }
  ).values();
}
