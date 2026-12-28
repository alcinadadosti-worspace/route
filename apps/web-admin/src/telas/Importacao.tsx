import { useEffect, useMemo, useRef, useState } from 'react';
import type { CentroDistribuicao, PedidoDigitado as CamposDigitados, RelatorioImportacao } from '@rota/shared';
import {
  clientesAindaACompletar,
  contarEnderecosALocalizar,
  digitarPedido,
  importarArquivos,
  listarCds,
  localizarEnderecos,
} from '../api';
import { CompletarDados } from '../CompletarDados';
import { numeroPtBr } from '../formatos';
import { PedidoDigitado } from '../PedidoDigitado';
import { resumoDoSalvo } from '../formularioCliente';
import { confirmarDescarte } from '../alteracoesPendentes';
import {
  ANDAMENTO_INICIAL,
  botaoDoLocalizar,
  resumoDaLocalizacao,
  somarLote,
  type AndamentoDaLocalizacao,
} from '../localizacao';
import {
  cabecalhoDoLote,
  conferirAindaACompletar,
  descricaoDoEnvio,
  resolvidosFora,
  separarSemMotorista,
  somarEnvios,
  type Envio,
  type SemMotorista,
} from '../loteDeImportacao';

/**
 * O lote vive FORA do componente (e na sessão da aba do navegador): trocar de
 * aba desmonta a tela, e voltar da aba Clientes ou Rotas encontrava a lista de
 * romaneios vazia — como se nada tivesse sido enviado.
 *
 * O ENVIO em curso também: trocar de aba no meio dele perdia o resultado (a
 * importação acabava no servidor, mas não entrava na lista), e a tela, de
 * volta, deixava soltar outro arquivo em paralelo.
 */
interface EstadoDoLote {
  /** De quem é o lote (uid). Sair e entrar com outra conta na mesma aba do
   * navegador mostrava os romaneios e os formulários da conta anterior — e o
   * romaneio novo se somava a eles. */
  dono: string | null;
  envios: Envio[];
  /** Clientes fora da base já resolvidos neste lote (id → o que foi salvo). */
  completados: Record<string, string>;
  /** Arquivos sendo processados agora, e desde quando (null = nenhum envio em curso). */
  enviando: { arquivos: string[]; desde: number } | null;
  erroDoEnvio: string | null;
  /** Romaneios impressos SEM motorista, esperando o operador dizer de qual CD
   * sai a carga — com o arquivo, para reenviar só ele. Só na memória: `File`
   * não cabe na sessionStorage; recarregada a página, solta-se o PDF de novo. */
  aguardandoCd: Array<SemMotorista & { file: File }>;
}
const CHAVE_DA_SESSAO = 'rota.importacao.lote';
const lote: EstadoDoLote = {
  ...(() => {
    try {
      const salvo = sessionStorage.getItem(CHAVE_DA_SESSAO);
      if (salvo) return JSON.parse(salvo) as Pick<EstadoDoLote, 'dono' | 'envios' | 'completados'>;
    } catch {
      // Sem sessionStorage (modo privado, cota): o lote vale só enquanto a página estiver aberta.
    }
    return { dono: null, envios: [], completados: {} };
  })(),
  enviando: null,
  erroDoEnvio: null,
  aguardandoCd: [],
};
const ouvintes = new Set<() => void>();
function mudarLote(mudanca: Partial<EstadoDoLote>) {
  Object.assign(lote, mudanca);
  try {
    sessionStorage.setItem(
      CHAVE_DA_SESSAO,
      JSON.stringify({ dono: lote.dono, envios: lote.envios, completados: lote.completados }),
    );
  } catch {
    // Idem: sem onde guardar, segue só na memória.
  }
  for (const avisar of ouvintes) avisar();
}
/** O lote, redesenhando a tela quando ele muda — inclusive com ela remontada. */
function useLote(): EstadoDoLote {
  const [, redesenhar] = useState(0);
  useEffect(() => {
    const avisar = () => redesenhar((n) => n + 1);
    ouvintes.add(avisar);
    return () => void ouvintes.delete(avisar);
  }, []);
  return lote;
}

/** A conta logada mudou (ou saiu): o lote de outra conta não aparece nela.
 * Recarregar a página com a mesma conta mantém o lote. */
export function trocarDonoDoLote(uid: string | null): void {
  if (lote.dono === uid) return;
  mudarLote({ dono: uid, envios: [], completados: {}, enviando: null, erroDoEnvio: null, aguardandoCd: [] });
}

/** Manda os arquivos e põe o resultado no lote — fora do componente, para não
 * se perder se a tela for desmontada no meio. */
async function enviarAoLote(aceitos: File[], cdSemMotorista?: string): Promise<boolean> {
  const arquivos = aceitos.map((f) => f.name);
  const marca = { arquivos, desde: Date.now() };
  const dono = lote.dono;
  mudarLote({ enviando: marca, erroDoEnvio: null });
  // Saiu da conta no meio do envio: o resultado não cai no lote de quem entrou.
  const aindaDoMesmo = () => lote.dono === dono && lote.enviando === marca;
  try {
    const novo = await importarArquivos(aceitos, cdSemMotorista);
    if (aindaDoMesmo()) {
      // A folha sem motorista não entrou: vira a pergunta do CD, com o arquivo
      // à mão para reenviar. O resto do envio entra no lote como sempre.
      const { relatorio, semMotorista, vazio } = separarSemMotorista(novo);
      const porNome = new Map(aceitos.map((f) => [f.name, f]));
      const perguntas = semMotorista.flatMap((s) => {
        const file = porNome.get(s.arquivo);
        return file ? [{ ...s, file }] : [];
      });
      mudarLote({
        envios: vazio
          ? lote.envios
          : [...lote.envios, { quando: new Date().toISOString(), arquivos, relatorio }],
        // A mesma folha mandada de novo não pergunta duas vezes. Pela ROTA e
        // pelo nome: todo PDF da plataforma baixa com o mesmo nome, e só o
        // nome trocaria a pergunta de uma rota pela de outra.
        aguardandoCd: [
          ...lote.aguardandoCd.filter((a) => !perguntas.some((p) => p.arquivo === a.arquivo && p.rota === a.rota)),
          ...perguntas,
        ],
      });
    }
    return true;
  } catch (e) {
    if (aindaDoMesmo()) mudarLote({ erroDoEnvio: e instanceof Error ? e.message : 'Falha na importação' });
    return false;
  } finally {
    if (lote.enviando === marca) mudarLote({ enviando: null });
  }
}

/** O operador disse de qual CD sai a folha sem motorista: reenvia SÓ ela, com
 * o CD. A pergunta só sai da tela se o envio chegou — sem rede, fica para
 * tentar de novo sem caçar o PDF. */
async function importarComCd(pergunta: EstadoDoLote['aguardandoCd'][number], cdId: string): Promise<void> {
  if (!lote.aguardandoCd.includes(pergunta) || lote.enviando) return;
  const foi = await enviarAoLote([pergunta.file], cdId);
  if (foi) mudarLote({ aguardandoCd: lote.aguardandoCd.filter((a) => a !== pergunta) });
}

/** O pedido digitado à mão entra no lote como um envio — também fora do
 * componente, pelo mesmo motivo. Só o que ENTROU vai para a lista: o repetido
 * fica no formulário, que diz por quê. */
async function digitarNoLote(campos: CamposDigitados): Promise<RelatorioImportacao> {
  const dono = lote.dono;
  const relatorio = await digitarPedido(campos);
  if (relatorio.importados > 0 && lote.dono === dono) {
    const descricao = `Pedido ${campos.pedido.trim()} digitado à mão · ${campos.nome.trim().toUpperCase()}`;
    mudarLote({ envios: [...lote.envios, { quando: new Date().toISOString(), arquivos: [], descricao, relatorio }] });
  }
  return relatorio;
}

/** Fluxo 1 — o operador solta os romaneios do dia (ou a planilha/XMLs do ERP) (RF-01, RF-04). */
export function Importacao() {
  const inputRef = useRef<HTMLInputElement>(null);
  const [arrastando, setArrastando] = useState(false);
  const { envios, completados, enviando, erroDoEnvio, aguardandoCd } = useLote();
  const [segundos, setSegundos] = useState(0);
  const [erro, setErro] = useState<string | null>(null);
  /** O "＋": escolhendo o que adicionar, ou com o formulário de digitar aberto. */
  const [adicionando, setAdicionando] = useState<null | 'escolher' | 'digitar'>(null);
  /** Progresso da localização de endereços (passo separado, pago e em lotes). */
  const [localizando, setLocalizando] = useState<{ feitos: number; restantes: number } | null>(null);
  /** Resultado da última localização — fica na tela (sumia em 4 s, e o número
   * dos que a busca não achou nunca aparecia). */
  const [ultimaLocalizacao, setUltimaLocalizacao] = useState<AndamentoDaLocalizacao | null>(null);
  /** Fila da busca — o botão existe SEMPRE que há fila. Antes ele só aparecia
   * logo depois de uma importação, e as telas que mandam "use Localizar
   * endereços na Importação" levavam a uma aba sem botão nenhum. */
  const [naFila, setNaFila] = useState<number | null>(null);
  /** A contagem FALHOU (≠ ainda não veio). Sem lote na tela, o botão só
   * aparecia com fila > 0 — contagem falhada o escondia, e com ele o único
   * jeito de localizar os pedidos liberados em "Fora da montagem". */
  const [contagemFalhou, setContagemFalhou] = useState(false);
  // Para dar nome ao CD no relatório (a importação devolve o id) e para o
  // seletor de CD do pedido digitado.
  const [cds, setCds] = useState<Record<string, CentroDistribuicao>>({});
  /** A lista de CDs não veio. Engolido, o erro deixava o "Digitar pedido" sem
   * nenhum CD para escolher — e salvar respondia "Escolha o CD." — até trocar
   * de aba e voltar. A Importação é a primeira tela: abre com a API acordando. */
  const [erroCds, setErroCds] = useState<string | null>(null);
  /** Sair da aba PARA o laço: ele seguia invisível, e voltar e clicar de novo
   * punha dois laços pagos em paralelo sobre a mesma fila. */
  const montado = useRef(true);
  useEffect(() => {
    // Religa na (re)montagem: o React monta, desmonta e remonta em
    // desenvolvimento, e só desligar deixava a tela "desmontada" para sempre —
    // a contagem da fila nunca aparecia.
    montado.current = true;
    return () => {
      montado.current = false;
      // O erro do envio já foi visto: ele ficava ao lado de tudo o que se
      // fazia depois ("Localização concluída" com "Sem resposta do
      // servidor" embaixo). O que falhou com a tela fechada continua até ela
      // ser aberta e deixada.
      if (lote.erroDoEnvio && !lote.enviando) mudarLote({ erroDoEnvio: null });
    };
  }, []);

  function contarFila() {
    contarEnderecosALocalizar()
      .then((r) => {
        if (!montado.current) return;
        setNaFila(r.restantes);
        setContagemFalhou(false);
      })
      .catch(() => {
        if (!montado.current) return;
        setNaFila(null);
        setContagemFalhou(true);
      });
  }

  function carregarCds() {
    setErroCds(null);
    listarCds()
      .then((c) => montado.current && setCds(c))
      .catch((e) => montado.current && setErroCds(e instanceof Error ? e.message : 'Falha ao carregar os CDs'));
  }
  useEffect(carregarCds, []);
  // Abrir o formulário de digitar sem CD nenhum na mão tenta de novo sozinho:
  // é ali que a falta deles trava o trabalho.
  useEffect(() => {
    if (adicionando === 'digitar' && Object.keys(cds).length === 0 && erroCds) carregarCds();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adicionando]);

  // A fila conta ao abrir e a cada envio que entra no lote. Contar no fim do
  // `enviar` falhava quando o Admin trocava de aba no meio: a tela que mandou
  // já não existia, a de volta tinha contado antes de a importação acabar, e
  // o Localizar ficava desligado com endereço na fila.
  useEffect(() => {
    contarFila();
  }, [envios.length]);

  // O relógio do "processando": com a API acordando o envio leva até 1 min, e
  // uma tela parada nesse tempo parecia travada.
  useEffect(() => {
    if (!enviando) return;
    // Conta desde o INÍCIO do envio, não da montagem: voltando de outra aba no
    // meio dele, o relógio continua de onde estava.
    const marcar = () => setSegundos(Math.floor((Date.now() - enviando.desde) / 1000));
    marcar();
    const relogio = setInterval(marcar, 1000);
    return () => clearInterval(relogio);
  }, [enviando]);

  const relatorio = useMemo(() => somarEnvios(envios), [envios]);

  // Completado na aba Clientes (ou noutro computador) sai daqui: o formulário
  // guardado no lote ficava aberto e vazio, e preenchê-lo regravava o que já
  // tinha sido salvo. Confere ao abrir a tela — é como se volta da aba Clientes.
  // Em lotes de 200 (o que o servidor confere por vez), e só sai da lista quem
  // foi conferido. Sem resposta: fica a lista como está — o formulário ainda
  // funciona.
  useEffect(() => {
    const lista = somarEnvios(lote.envios)?.clientesACompletar ?? [];
    const pendentes = lista.filter((c) => !(c.id in lote.completados));
    if (pendentes.length === 0) return;
    const dono = lote.dono;
    void conferirAindaACompletar(
      pendentes.map((c) => c.id),
      clientesAindaACompletar,
    ).then(({ conferidos, aindaEsperam }) => {
      if (lote.dono !== dono) return;
      const fora = resolvidosFora(lista, aindaEsperam, lote.completados, conferidos);
      if (fora.length === 0) return;
      const completados = { ...lote.completados };
      for (const id of fora) completados[id] = 'dados já completados em outra tela';
      mudarLote({ completados });
    });
  }, []);
  const aCompletar = (relatorio?.clientesACompletar ?? []).filter((c) => !(c.id in completados));
  // O CD já em uso no lote abre selecionado: os pedidos de uma rota são de um CD só.
  const cdsDoLote = Object.keys(relatorio?.porCd ?? {}).filter((id) => id in cds);
  const cdDoLote = cdsDoLote.length === 1 ? cdsDoLote[0]! : '';

  async function enviar(lista: FileList | null) {
    // Copia ANTES de limpar: `files` é uma lista VIVA do input, e zerar o value
    // esvaziaria a lista que acabamos de receber.
    const escolhidos = Array.from(lista ?? []);
    // Limpar a seleção é o que permite reenviar OS MESMOS arquivos: sem isto o
    // input não dispara `change` de novo e a tela não faz nada — justo a
    // tentativa mais provável depois de uma importação que falhou (API dormindo).
    if (inputRef.current) inputRef.current.value = '';
    if (escolhidos.length === 0) return;
    const aceitos = escolhidos.filter((f) => /\.(xml|xlsx|pdf)$/i.test(f.name));
    if (aceitos.length === 0) {
      setErro('Nenhum romaneio (.pdf), planilha (.xlsx) ou .xml entre os selecionados.');
      return;
    }
    // O envio novo ENTRA no lote — não substitui o anterior: os romaneios de
    // uma rota vão chegando um a um, e os formulários abertos continuam.
    if (lote.enviando) return;
    setErro(null);
    // A contagem de antes do envio não vale para o que está chegando: o botão
    // seguia "Nenhum endereço esperando a busca" durante a importação.
    setNaFila(null);
    await enviarAoLote(aceitos);
  }

  /** Esvazia a LISTA da tela para a próxima rota — os pedidos já importados
   * continuam no sistema. */
  function comecarOutraRota() {
    if (!confirmarDescarte()) return;
    if (!window.confirm('Limpar a lista desta tela para começar outra rota? Os pedidos já importados continuam no sistema.')) {
      return;
    }
    mudarLote({ envios: [], completados: {}, erroDoEnvio: null, aguardandoCd: [] });
    setUltimaLocalizacao(null);
  }

  /**
   * Roda lote a lote até acabar. Sequencial de propósito: cada lote é uma
   * requisição que já leva ~10 s, e emendar duas em paralelo só aproxima o
   * limite de taxa da Google — cujo estouro derruba o lote inteiro.
   */
  async function localizar() {
    if (localizando) return;
    setErro(null);
    if (lote.erroDoEnvio) mudarLote({ erroDoEnvio: null });
    setUltimaLocalizacao(null);
    setLocalizando({ feitos: 0, restantes: naFila ?? 0 });
    // O que fica sem coordenada voltaria ao começo da fila: sem saltá-lo
    // (`pular`, ver localizacao.ts), este laço repetiria o mesmo lote para
    // sempre — e cada volta é dinheiro gasto.
    let andamento = ANDAMENTO_INICIAL;
    try {
      for (;;) {
        if (!montado.current) return;
        const passo = somarLote(andamento, await localizarEnderecos(andamento.pular));
        andamento = passo.andamento;
        if (montado.current) setLocalizando({ feitos: andamento.feitos, restantes: andamento.restantes });
        if (!passo.continuar) break;
      }
      if (montado.current) setUltimaLocalizacao(andamento);
    } catch (e) {
      if (montado.current) setErro(e instanceof Error ? e.message : 'Falha ao localizar endereços');
    } finally {
      if (montado.current) {
        setLocalizando(null);
        contarFila();
      }
    }
  }

  // Localizar no mapa: passo próprio (é PAGO), disponível sempre que há entrega
  // sem ponto — inclusive a liberada em "Fora da montagem".
  const estadoLocalizar = botaoDoLocalizar(naFila);
  const botaoLocalizar = (
    <button
      className="primaria"
      disabled={localizando !== null || enviando !== null || !estadoLocalizar.habilitado}
      onClick={() => void localizar()}
    >
      {localizando ? (
        <>
          <span className="giro pequeno" aria-hidden="true" />
          Localizando… {numeroPtBr(localizando.feitos)} feito(s), {numeroPtBr(localizando.restantes)} na fila
        </>
      ) : (
        estadoLocalizar.rotulo
      )}
    </button>
  );
  // "Concluída" só quando não houve falha: com a Google recusando, a tela dizia
  // "0 endereço(s) ganharam ponto. Monte a rota" — sucesso, sem erro nenhum.
  const resumo = ultimaLocalizacao && resumoDaLocalizacao(ultimaLocalizacao);
  const resultadoDaLocalizacao = resumo && !localizando && (
    <div className={resumo.tipo} style={{ marginTop: 8 }}>
      {resumo.texto}
    </div>
  );

  return (
    <section className="cartao">
      <h2>Importação do dia</h2>
      <p style={{ color: 'var(--texto-2)' }}>
        Arraste o <strong>romaneio em PDF</strong> da Plataforma Logística do Boticário — ou clique para selecionar.
        Se a rota vem em <strong>mais de um romaneio</strong>, acrescente os outros com o botão{' '}
        <strong>＋ Adicionar</strong> — ali também dá para <strong>digitar um pedido</strong> da folha, com as mesmas
        colunas do romaneio; quando tiver mandado todos, clique em{' '}
        <strong>Localizar endereços no mapa</strong>. O CD sai do motorista da folha: Caique Santos = Palmeira dos
        Índios, Paulo Rogério Santos = Penedo; folha impressa sem motorista, o painel pergunta o CD. Reenviar a mesma folha é inócuo — o pedido repetido é ignorado.
      </p>
      {/* O cadastro fica guardado no banco: pedir que ele acompanhe todo
          romaneio fazia parecer obrigatório um arquivo que se manda uma vez. */}
      <p style={{ color: 'var(--texto-2)' }}>
        A <strong>base de revendedoras</strong> (cadastro e pedidos do ERP) fica guardada no sistema — não precisa
        vir junto: cada linha do romaneio é cruzada com ela e entra com telefone, papel e referência. Quem não está
        na base entra normalmente, só com nome e endereço, e o painel pede o resto logo abaixo. A planilha
        ConsultaPedidos e os XMLs de NF-e continuam aceitos.
      </p>

      {/* O seletor de arquivo, um só para a zona grande e para o "+". */}
      <input
        ref={inputRef}
        type="file"
        accept=".pdf,.xml,.xlsx"
        multiple
        hidden
        onChange={(e) => void enviar(e.target.files)}
      />

      {/* Antes do primeiro envio: a zona grande. Depois, ela dá lugar ao
          cartão da rota com o "+" — o usuário pediu um botão claro para
          acrescentar o romaneio seguinte, não "solte de novo na zona". */}
      {envios.length === 0 && (
        <div
          className={`zona-upload${arrastando ? ' ativa' : ''}${enviando ? ' enviando' : ''}`}
          aria-disabled={enviando !== null}
          aria-busy={enviando !== null}
          onClick={() => !enviando && inputRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            if (!enviando) setArrastando(true);
          }}
          onDragLeave={() => setArrastando(false)}
          onDrop={(e) => {
            e.preventDefault();
            setArrastando(false);
            if (!enviando) void enviar(e.dataTransfer.files);
          }}
        >
          {enviando ? <Processando arquivos={enviando.arquivos} segundos={segundos} /> : 'SOLTE OS ROMANEIOS (PDF) AQUI'}
        </div>
      )}
      {envios.length === 0 && adicionando !== 'digitar' && (
        <button className="alvo-toque" style={{ marginTop: 8 }} onClick={() => setAdicionando('digitar')}>
          ⌨ Ou digitar um pedido da folha
        </button>
      )}

      {(erro ?? erroDoEnvio) && <div className="erro">{erro ?? erroDoEnvio}</div>}

      {/* Romaneio impresso antes de a plataforma atribuir o motorista: nada
          dele entrou. Quem sabe de qual galpão sai a carga é o operador — o
          app não adivinha pela cidade. */}
      {aguardandoCd.map((a) => (
        <div key={`${a.rota}-${a.arquivo}`} className="alerta">
          <strong>
            Rota {a.rota || '?'}
            {a.pacotes !== null && ` · ${numeroPtBr(a.pacotes)} pacote(s)`}
          </strong>{' '}
          — a folha veio <strong>sem motorista</strong>, e é pelo motorista que o app sabe o CD. Nada dela foi
          importado ainda. De qual CD sai esta carga?
          <div className="lote-acoes" style={{ marginTop: 8 }}>
            {Object.entries(cds).map(([cdId, cd]) => (
              <button
                key={cdId}
                className="primaria"
                disabled={enviando !== null || localizando !== null}
                onClick={() => {
                  // O nome cadastrado já traz o "CD" ("CD Penedo"): "saindo do CD
                  // ${cd.nome}" lia "saindo do CD CD Penedo".
                  if (!window.confirm(`Importar a rota ${a.rota || '?'} com a carga saindo de: ${cd.nome}?`)) return;
                  void importarComCd(a, cdId);
                }}
              >
                {cd.nome}
              </button>
            ))}
            {Object.keys(cds).length === 0 && (
              <>
                <span>{erroCds ?? 'Carregando os CDs…'}</span>
                {erroCds && (
                  <button className="alvo-toque" onClick={carregarCds}>
                    Tentar de novo
                  </button>
                )}
              </>
            )}
            <button
              className="ligacao alvo-toque"
              disabled={enviando !== null}
              onClick={() => mudarLote({ aguardandoCd: lote.aguardandoCd.filter((x) => x !== a) })}
            >
              Não importar
            </button>
          </div>
          <span className="mono" style={{ fontSize: '0.85em' }}>{a.arquivo}</span>
        </div>
      ))}

      {/* O cartão da rota: o que JÁ entrou, o "+" para o romaneio seguinte e o
          Localizar — tudo junto, na ordem em que se faz. Aceita soltar PDF
          em cima também. */}
      {envios.length > 0 && (
        <div
          className={`lote-importacao${arrastando ? ' ativa' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            if (!enviando) setArrastando(true);
          }}
          onDragLeave={() => setArrastando(false)}
          onDrop={(e) => {
            e.preventDefault();
            setArrastando(false);
            if (!enviando) void enviar(e.dataTransfer.files);
          }}
        >
          <div className="lote-cabecalho">
            <strong>{cabecalhoDoLote(relatorio, envios.length)}</strong>
            <button className="ligacao alvo-toque" disabled={enviando !== null || localizando !== null} onClick={comecarOutraRota}>
              Começar outra rota
            </button>
          </div>
          <ul>
            {envios.map((e, i) => (
              <li key={`${e.quando}-${i}`}>
                <span className="mono">{horaCurta(e.quando)}</span> {descricaoDoEnvio(e).join(' · ')}
                {e.relatorio.duplicados > 0 && ` (${e.relatorio.duplicados} repetido(s), ignorado(s))`}
              </li>
            ))}
          </ul>
          {enviando && <Processando arquivos={enviando.arquivos} segundos={segundos} />}
          <div className="lote-acoes">
            {adicionando === 'escolher' ? (
              <>
                <button
                  disabled={enviando !== null || localizando !== null}
                  onClick={() => {
                    setAdicionando(null);
                    inputRef.current?.click();
                  }}
                >
                  📄 Romaneio em PDF
                </button>
                <button onClick={() => setAdicionando('digitar')}>⌨ Digitar pedido</button>
                <button className="ligacao alvo-toque" onClick={() => setAdicionando(null)}>
                  Cancelar
                </button>
              </>
            ) : (
              <button
                disabled={localizando !== null || adicionando === 'digitar'}
                onClick={() => setAdicionando('escolher')}
              >
                ＋ Adicionar
              </button>
            )}
            {botaoLocalizar}
          </div>
          {!localizando && !ultimaLocalizacao && (
            <div className="decisao-aviso" style={{ marginTop: 8 }}>
              {estadoLocalizar.dica}
            </div>
          )}
          {resultadoDaLocalizacao}
        </div>
      )}

      {/* Fora do cartão de propósito: na mesma posição antes e depois do 1º
          envio — senão o primeiro pedido digitado recriava o formulário, e a
          frase dizendo para onde ele foi sumia. */}
      {adicionando === 'digitar' && (
        <PedidoDigitado
          cds={cds}
          erroCds={erroCds}
          recarregarCds={carregarCds}
          cdInicial={cdDoLote}
          enviar={digitarNoLote}
          aoFechar={() => setAdicionando(null)}
        />
      )}

      {/* Sem lote nesta tela, mas com entrega sem ponto (de outra sessão, ou
          liberada em "Fora da montagem"): o Localizar continua à mão. */}
      {envios.length === 0 && !enviando && (localizando || (naFila ?? 0) > 0 || contagemFalhou || ultimaLocalizacao) && (
        <div className="acoes-rota">
          {botaoLocalizar}
          {resultadoDaLocalizacao}
        </div>
      )}

      {relatorio && (
        <>
          <div className="grade-relatorio">
            {(relatorio.romaneios ?? 0) > 0 && <Metrica valor={relatorio.romaneios ?? 0} rotulo="Romaneios lidos" />}
            {(relatorio.digitados ?? 0) > 0 && <Metrica valor={relatorio.digitados ?? 0} rotulo="Digitados à mão" />}
            {/* Cadastro de revendedoras: não gera pedido nem cliente — fica
                guardado para casar os romaneios. */}
            {relatorio.revendedoras !== undefined && (
              <Metrica valor={relatorio.revendedoras} rotulo="Revendedoras guardadas" />
            )}
            {relatorio.clientesAtualizados !== undefined && (
              <Metrica valor={relatorio.clientesAtualizados} rotulo="Clientes atualizados" />
            )}
            {/* "Lidos" e não "Arquivos": na planilha e no romaneio conta linhas. */}
            <Metrica valor={relatorio.total} rotulo="Lidos" />
            <Metrica valor={relatorio.importados} rotulo="Pedidos importados" />
            {/* Entraram só com o que a folha traz: os dados se completam abaixo. */}
            {(relatorio.semCadastro ?? 0) > 0 && (
              <Metrica valor={relatorio.semCadastro ?? 0} rotulo="Fora da base de revendedoras" />
            )}
            {(relatorio.foraDoCd ?? 0) > 0 && (
              <Metrica valor={relatorio.foraDoCd ?? 0} rotulo="De outro CD (ignorados)" />
            )}
            <Metrica valor={relatorio.duplicados} rotulo="Duplicados" />
            <Metrica valor={relatorio.prontosParaRota} rotulo="Prontos p/ rota" />
            <Metrica valor={relatorio.geocodificados} rotulo="Geocodificados" />
            <Metrica valor={relatorio.aproximados} rotulo="Aproximados (a mapear)" />
            <Metrica valor={relatorio.pendentesDeMapeamento} rotulo="Pendentes de mapeamento" />
            {/* A subtração espelha a aba Decisões: a nota que levanta as duas
                perguntas aparece lá só na de retirada, e a de endereço reaparece
                depois de respondida. Contar o mesmo pedido nas duas métricas
                faria o operador procurar um cartão que ainda não está na tela. */}
            {/* Planilha: o ERP decide sozinho (Tipo de Entrega explícito). */}
            {(relatorio.retiradas ?? 0) > 0 && (
              <Metrica valor={relatorio.retiradas ?? 0} rotulo="Retirada no balcão" />
            )}
            {(relatorio.canceladas ?? 0) > 0 && (
              <Metrica valor={relatorio.canceladas ?? 0} rotulo="Canceladas no ERP (não entram)" />
            )}
            {/* As que já estavam no sistema saem sozinhas; o alerta de cada
                uma, abaixo, diz se estava numa rota. */}
            {(relatorio.canceladasApagadas ?? 0) > 0 && (
              <Metrica
                valor={relatorio.canceladasApagadas ?? 0}
                rotulo="Canceladas já importadas — apagadas"
              />
            )}
            {/* O ERP pode estar errado: ficam em Rotas > Fora da montagem, liberáveis. */}
            {(relatorio.jaEntregues ?? 0) > 0 && (
              <Metrica valor={relatorio.jaEntregues ?? 0} rotulo="Entregues no ERP (fora da montagem)" />
            )}
            {/* XML: retirada é palpite do modFrete e pede confirmação. */}
            {(relatorio.retiradaAConfirmar ?? 0) > 0 && (
              <Metrica valor={relatorio.retiradaAConfirmar ?? 0} rotulo="Retirada a confirmar" />
            )}
            <Metrica
              valor={relatorio.pendentesDeDecisao - (relatorio.retiradaAConfirmar ?? 0)}
              rotulo="Aguardando escolha de endereço"
            />
            <Metrica valor={relatorio.rejeitados.length} rotulo="Rejeitados" />
            <Metrica valor={relatorio.semCarga ?? 0} rotulo="Rota sem peso" />
          </div>

          {(relatorio.foraDoCd ?? 0) > 0 && (
            <div className="alerta">
              {relatorio.foraDoCd} pedido(s) são de <strong>outro CD</strong> e não foram importados: esta conta é só
              do seu. Quem importa os de lá é a conta do outro CD, ou a geral.
            </div>
          )}

          {(relatorio.semCarga ?? 0) > 0 && (
            <div className="alerta">
              {relatorio.semCarga} nota(s) <strong>de rota</strong> chegaram sem volume nem peso (
              <span className="mono">qVol=0</span>, <span className="mono">pesoB=0.000</span>).
              Quem carrega o caminhão fica sem essa informação nessas entregas. Nota de retirada
              não conta aqui: o ERP zera o volume de propósito no que ninguém vai carregar.
            </div>
          )}

          {/* De qual CD saiu cada nota, pelo CNPJ do emitente (seção 8.5). É a
              conferência que o operador faz de olho: se uma remessa que devia
              ser toda de um galpão vem dividida, algo entrou errado. */}
          {Object.keys(relatorio.porCd ?? {}).length > 0 && (
            <div className="por-cd">
              Origem das notas:{' '}
              {Object.entries(relatorio.porCd)
                .map(
                  ([cdId, quantas]) =>
                    `${cdId === '—' ? 'emitente não reconhecido' : (cds[cdId]?.nome ?? cdId)} (${quantas})`,
                )
                .join(' · ')}
            </div>
          )}

          {/* Um mesmo cliente pode render dois alertas na mesma remessa (mudança
              de cadastro + entrega em local diverso): a chave leva o índice. */}
          {relatorio.alertas.map((a, i) => (
            <div key={`${a.clienteId}-${i}`} className="alerta">
              <strong>{a.nome}:</strong> {a.mensagem}
            </div>
          ))}
          {/* Refeito com o lote inteiro (somado, ele se repetia por envio). */}
          {aCompletar.length > 0 && (
            <div className="alerta">
              <strong>Fora da base de revendedoras:</strong> {aCompletar.length} destinatária(s) não estão na base e
              entraram só com o que a folha traz (nome e endereço). Complete o telefone e a referência logo abaixo — ou
              depois, na aba Clientes. Pedido do site (Consumidor Final) é sempre assim.
            </div>
          )}

          {/* O formulário de cada um ALI, logo depois de importar: é quando o
              Admin Estoque tem o romaneio na mão — e antes de montar a rota. */}
          {(relatorio.clientesACompletar ?? []).length > 0 && (
            <div className="acoes-rota">
              <h3>Completar dados — fora da base de revendedoras</h3>
              {(relatorio.clientesACompletar ?? []).map((c) =>
                c.id in completados ? (
                  <div key={c.id} className="sucesso" style={{ marginTop: 8 }}>
                    {c.nome}: {completados[c.id]}
                  </div>
                ) : (
                  <CompletarDados
                    key={c.id}
                    cliente={c}
                    aoConcluir={(atualizado, corpo) => {
                      mudarLote({ completados: { ...lote.completados, [c.id]: resumoDoSalvo(corpo, atualizado.telefone) } });
                    }}
                  />
                ),
              )}
            </div>
          )}

          {/* Índice na chave: o romaneio recusa várias linhas com o mesmo "arquivo". */}
          {relatorio.rejeitados.map((r, i) => (
            <div key={`${r.arquivo}-${i}`} className="erro">
              <span className="mono">{r.arquivo}</span> — {r.motivo}
            </div>
          ))}
        </>
      )}
    </section>
  );
}

/** "2026-10-27T17:32:10Z" → "14:32" na hora local. */
function horaCurta(iso: string): string {
  return new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

function Metrica({ valor, rotulo }: { valor: number; rotulo: string }) {
  return (
    <div className="metrica">
      <div className="valor">{numeroPtBr(valor)}</div>
      <div className="rotulo">{rotulo}</div>
    </div>
  );
}

/** O "processando" do envio: giro, relógio e barra em movimento — parada por
 * até 1 min (API acordando), a tela parecia travada. */
function Processando({ arquivos, segundos }: { arquivos: string[]; segundos: number }) {
  return (
    <div className="processando-bloco">
      <div className="processando" role="status" aria-live="polite">
        <span className="giro" aria-hidden="true" />
        <div>
          <strong>
            Processando {arquivos.length} arquivo(s)… {segundos} s
          </strong>
          <div className="processando-detalhe">{arquivos.join(' · ')}</div>
          <div className="processando-detalhe">
            {segundos >= 15
              ? 'O servidor pode levar até 1 minuto para acordar — continue com a tela aberta.'
              : 'Lendo as folhas e cruzando com a base de revendedoras…'}
          </div>
        </div>
      </div>
      <div className="barra-indeterminada" aria-hidden="true">
        <span />
      </div>
    </div>
  );
}
