import { useState } from 'react';
import type { ResultadoEntrega } from '@rota/shared';
import { redimensionarFoto } from './servicoFotos';
import { BotoesDeFoto } from './BotoesDeFoto';
import { textoDoErroAoGuardar } from './filaDeFotos';
import { OPCOES_QUEM, ROTULO_QUEM, textoDeQuemRecebeu, type QuemRecebeu } from './quemRecebeu';

/**
 * Comprovante de entrega — o passo entre "cheguei" e "confirmado".
 *
 * O Admin Estoque hoje tem só hora e GPS. Diante de um "não recebi" semanas
 * depois, isso não responde nada. O nome de quem recebeu, perguntado na porta,
 * é o que transforma discussão em consulta: é um fato que a revendedora
 * confirma ou desmente na hora.
 *
 * A FOTO do comprovante é só do insucesso, e a razão é contra a intuição:
 * entrega feita quase nunca é contestada; o que gera briga é o "cliente
 * ausente" contra o "eu estava em casa". Uma foto do portão fechado, com hora
 * e posição, encerra essa conversa. Na entrega, a foto que vale é a da
 * fachada, pedida depois do "Sim, estou na porta" e guardada no dossiê.
 */
export function Comprovante({
  resultado,
  nomeCliente,
  localAConfirmar = false,
  outrasNotas = [],
  aoConfirmar,
  aoCancelar,
}: {
  resultado: ResultadoEntrega;
  nomeCliente: string;
  /**
   * O local desta cliente ainda não foi confirmado em campo: a confirmação
   * pergunta "está na porta dela?" — "Sim" marca o local com o GPS de agora,
   * "Não" é o caminho de quem deixou com outra pessoa ou confirma de longe
   * (pin errado fica gravado para sempre).
   */
  localAConfirmar?: boolean;
  /** Números das OUTRAS notas da mesma cliente nesta rota que ainda esperam
   * resultado (`outrasNotasDaCliente`). Vão junto, por padrão: o pacote é um
   * só na mão dela, e confirmar nota a nota era digitar o nome três vezes. */
  outrasNotas?: Array<number | string>;
  /** Promessa = a confirmação ainda está correndo (GPS, foto); o botão diz "registrando". */
  aoConfirmar: (dados: {
    recebidoPor: string | null;
    foto: Blob | null;
    marcarLocal: boolean;
    /** As `outrasNotas` levam o mesmo resultado. */
    juntas: boolean;
  }) => unknown;
  aoCancelar: () => void;
}) {
  /**
   * Confirmação em curso: até 8 s de GPS. Sem nada na tela, o motorista
   * achava que o toque não pegou — e o Voltar seguido de outro resultado era
   * ignorado enquanto a primeira gravava. O Voltar continua valendo: desiste.
   */
  const [registrando, setRegistrando] = useState(false);
  /**
   * Quem recebeu, em um toque. Digitar o nome a cada porta (pedido do
   * motorista no primeiro dia, 22/12/2026) era o passo mais lento do
   * comprovante — e o nome digitado saía cada vez de um jeito ("Marido", "vizinha", só o primeiro nome).
   * Os botões gravam o mesmo texto que ele digitava; "Outra pessoa" abre o
   * campo para o caso que não cabe neles.
   */
  const [quem, setQuem] = useState<QuemRecebeu | null>(null);
  const [outraPessoa, setOutraPessoa] = useState('');
  const recebidoPor = textoDeQuemRecebeu(quem, nomeCliente, outraPessoa);
  const [juntas, setJuntas] = useState(true);
  const vaoJuntas = juntas && outrasNotas.length > 0;
  const [foto, setFoto] = useState<Blob | null>(null);
  const [preparandoFoto, setPreparandoFoto] = useState(false);
  const [erroFoto, setErroFoto] = useState<string | null>(null);
  const entregue = resultado === 'entregue';
  const perguntarPorta = entregue && localAConfirmar;
  const rotuloConfirmar = vaoJuntas
    ? `${entregue ? 'confirmar as' : 'registrar nas'} ${outrasNotas.length + 1} notas`
    : entregue
      ? 'confirmar entrega'
      : 'registrar insucesso';

  function confirmar(naPorta: boolean) {
    const emCurso = aoConfirmar({
      recebidoPor,
      foto: entregue ? null : foto,
      marcarLocal: perguntarPorta && naPorta,
      juntas: vaoJuntas,
    });
    if (emCurso instanceof Promise) {
      setRegistrando(true);
      const terminou = () => setRegistrando(false);
      emCurso.then(terminou, terminou);
    }
  }

  async function aoEscolherFoto(arquivo: Blob) {
    setPreparandoFoto(true);
    setErroFoto(null);
    try {
      setFoto(await redimensionarFoto(arquivo));
    } catch (erro) {
      console.error('Falha ao preparar a foto', erro);
      setErroFoto(textoDoErroAoGuardar(erro));
    } finally {
      setPreparandoFoto(false);
    }
  }

  return (
    <div className="comprovante">
      {entregue ? (
        <>
          <div className="comprovante-campo">
            Quem está recebendo?
            <div className="quem-recebeu" role="radiogroup" aria-label="Quem está recebendo">
              {OPCOES_QUEM.map((opcao) => (
                <button
                  key={opcao}
                  type="button"
                  role="radio"
                  aria-checked={quem === opcao}
                  className={`quem-opcao${quem === opcao ? ' ativa' : ''}`}
                  onClick={() => setQuem(opcao)}
                >
                  {opcao === 'cliente' ? primeiroNome(nomeCliente) : ROTULO_QUEM[opcao]}
                </button>
              ))}
            </div>
            {quem === 'outro' && (
              <input
                type="text"
                value={outraPessoa}
                onChange={(e) => setOutraPessoa(e.target.value)}
                placeholder="Ex.: filho, sobrinha, dono do mercadinho…"
                // O limite é de REGRA: `firestore.rules` recusa nome com 120
                // caracteres ou mais, e a escrita falharia calada.
                maxLength={100}
                autoFocus
                enterKeyHint="done"
              />
            )}
          </div>
          <div className="comprovante-dica">
            Pergunte em voz alta e anote. É o que responde um “não recebi” daqui a um mês.
          </div>
        </>
      ) : (
        <div className="comprovante-dica destaque">
          📷 <strong>Tire uma foto</strong> — portão fechado, casa, o que mostrar a situação. O
          insucesso é o que mais gera reclamação, e a foto encerra a conversa.
        </div>
      )}

      {/* A foto do comprovante ficou só no INSUCESSO, onde é a prova. Na
          entrega era opcional, morria no registro e ninguém tirava (0 de 70 no
          primeiro dia); a foto que vale ali é a da FACHADA, pedida depois de
          confirmar, e que fica no dossiê da cliente (`pedirFotoDaFachada`). */}
      {!entregue && (
        <>
          {/* Pela câmera do celular, o app morto levava junto o insucesso
              aberto: a foto vive só aqui até ele confirmar. */}
          <BotoesDeFoto
            rotuloCamera={foto ? 'Trocar foto' : 'Fotografar a situação'}
            ocupado={preparandoFoto || registrando}
            aoEscolher={(arquivo) => void aoEscolherFoto(arquivo)}
          />
          {preparandoFoto && <div className="comprovante-dica">preparando a foto…</div>}
          {foto && !preparandoFoto && <div className="comprovante-dica">✔ Foto anexada</div>}
          {erroFoto && <div className="comprovante-dica">⚠ {erroFoto}</div>}
        </>
      )}

      {outrasNotas.length > 0 && (
        <label className="comprovante-local">
          <input type="checkbox" checked={juntas} onChange={(e) => setJuntas(e.target.checked)} />
          <span>
            📦 {entregue ? 'Entregar junto' : 'O mesmo para'}{' '}
            {outrasNotas.length === 1 ? 'a outra nota' : `as outras ${outrasNotas.length} notas`} de{' '}
            {primeiroNome(nomeCliente)} ({outrasNotas.join(', ')})
            <small>
              {juntas
                ? entregue
                  ? 'Um comprovante só: o mesmo nome de quem recebeu vale para todas.'
                  : 'O mesmo motivo fica registrado em todas.'
                : 'Só esta nota — as outras continuam na lista.'}
            </small>
          </span>
        </label>
      )}

      {perguntarPorta && (
        // A pergunta É a confirmação: antes eram uma caixa "estou na porta" e
        // um botão "Confirmar entrega" embaixo — o motorista lia a mesma coisa
        // duas vezes e passava pela caixa sem ler (22/12/2026: quatro clientes
        // deixadas com uma amiga ficaram com o local marcado na casa dela).
        <div className="comprovante-dica destaque">
          📍 <strong>Você está na porta da casa de {primeiroNome(nomeCliente)}?</strong> Se sim, o
          app marca este lugar como o local dela, para as próximas rotas.
        </div>
      )}
      <div className={`comprovante-acoes${perguntarPorta ? ' porta' : ''}`}>
        {perguntarPorta ? (
          <>
            <button
              // Vizinha recebe na casa DELA: com "Vizinho(a)" escolhido, o
              // destaque passa para o "Não". Os dois continuam valendo.
              className={quem === 'vizinho' ? '' : 'confirmar'}
              disabled={registrando}
              onClick={() => confirmar(true)}
            >
              {registrando ? 'Registrando… (lendo o GPS)' : `✔ Sim — ${rotuloConfirmar} e marcar aqui`}
            </button>
            <button
              className={quem === 'vizinho' ? 'confirmar' : ''}
              disabled={registrando}
              onClick={() => confirmar(false)}
            >
              Não — {rotuloConfirmar} sem marcar
              <small>deixei com outra pessoa, ou estou longe da casa</small>
            </button>
          </>
        ) : (
          <button className="confirmar" disabled={preparandoFoto || registrando} onClick={() => confirmar(false)}>
            {registrando ? 'Registrando… (lendo o GPS)' : `✔ ${rotuloConfirmar.charAt(0).toUpperCase()}${rotuloConfirmar.slice(1)}`}
          </button>
        )}
        <button onClick={aoCancelar}>Voltar</button>
      </div>
      {entregue && !recebidoPor && (
        // Não BLOQUEIA: há entrega em que não dá para anotar (deixou no
        // depósito, ninguém quis dizer o nome). Mas o motorista tem de saber o
        // que está abrindo mão.
        <div className="comprovante-dica">
          Sem nome, o comprovante fica só com hora e posição.
        </div>
      )}
    </div>
  );
}

function primeiroNome(nome: string): string {
  return nome.trim().split(/\s+/)[0] ?? 'Maria';
}
