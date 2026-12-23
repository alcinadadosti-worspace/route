import { useState } from 'react';
import type { ResultadoEntrega } from '@rota/shared';
import { redimensionarFoto } from './servicoFotos';
import { OPCOES_QUEM, ROTULO_QUEM, textoDeQuemRecebeu, type QuemRecebeu } from './quemRecebeu';

/**
 * Comprovante de entrega — o passo entre "cheguei" e "confirmado".
 *
 * O Admin Estoque hoje tem só hora e GPS. Diante de um "não recebi" semanas
 * depois, isso não responde nada. O nome de quem recebeu, perguntado na porta,
 * é o que transforma discussão em consulta: é um fato que a revendedora
 * confirma ou desmente na hora.
 *
 * A FOTO é opcional na entrega e destacada no insucesso, e a razão é contra a
 * intuição: entrega feita quase nunca é contestada; o que gera briga é o
 * "cliente ausente" contra o "eu estava em casa". Uma foto do portão fechado,
 * com hora e posição, encerra essa conversa — e é também onde o custo de
 * armazenamento se justifica.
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
   * O local desta cliente ainda não foi confirmado em campo: a entrega vai
   * marcá-lo com o GPS de agora. A caixa vem MARCADA — o normal é estar na
   * porta —, e desmarcar é o caminho de quem confirma de longe (do caminhão,
   * no fim do dia): pin errado fica gravado para sempre.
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
  const [marcarLocal, setMarcarLocal] = useState(true);
  const [juntas, setJuntas] = useState(true);
  const vaoJuntas = juntas && outrasNotas.length > 0;
  const [foto, setFoto] = useState<Blob | null>(null);
  const [preparandoFoto, setPreparandoFoto] = useState(false);
  const [erroFoto, setErroFoto] = useState(false);
  const entregue = resultado === 'entregue';

  async function aoEscolherFoto(evento: React.ChangeEvent<HTMLInputElement>) {
    const arquivo = evento.target.files?.[0];
    // Zera o input para permitir REPETIR a mesma foto depois de um erro — sem
    // isto o `change` não dispara de novo e o botão parece morto.
    evento.target.value = '';
    if (!arquivo) return;
    setPreparandoFoto(true);
    setErroFoto(false);
    try {
      setFoto(await redimensionarFoto(arquivo));
    } catch {
      setErroFoto(true);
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
                  onClick={() => {
                    setQuem(opcao);
                    // Vizinha recebe na casa DELA: a porta não é a da cliente
                    // (22/12: clientes deixadas com outra pessoa ficaram com o
                    // local marcado lá). Desmarca à vista — ele pode marcar de
                    // novo. "Outra pessoa" não mexe: pode ser em qualquer lugar.
                    if (opcao === 'vizinho') setMarcarLocal(false);
                    else if (opcao !== 'outro') setMarcarLocal(true);
                  }}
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

      <label className="foto-botao">
        📷 {foto ? 'Trocar foto' : entregue ? 'Foto (opcional)' : 'Fotografar a situação'}
        <input type="file" accept="image/*" capture="environment" hidden onChange={aoEscolherFoto} />
      </label>
      {preparandoFoto && <div className="comprovante-dica">preparando a foto…</div>}
      {foto && !preparandoFoto && <div className="comprovante-dica">✔ Foto anexada</div>}
      {erroFoto && (
        <div className="comprovante-dica">⚠ Não deu para preparar a foto — tente de novo</div>
      )}

      {entregue && localAConfirmar && (
        <label className="comprovante-local">
          <input
            type="checkbox"
            checked={marcarLocal}
            onChange={(e) => setMarcarLocal(e.target.checked)}
          />
          <span>
            📍 Estou na porta de {primeiroNome(nomeCliente)} — marcar este local no mapa
            <small>
              {marcarLocal
                ? // 22/12/2026: quatro clientes deixadas com uma amiga, noutra casa,
                  // ficaram com o local marcado ali — a caixa estava marcada.
                  'O app aprende onde ela mora. Desmarque se ela NÃO mora aqui: deixou com outra pessoa, em outra casa, na rua.'
                : 'Sem marcar: o local continua a confirmar na próxima entrega.'}
            </small>
          </span>
        </label>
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

      <div className="comprovante-acoes">
        <button
          className="confirmar"
          disabled={preparandoFoto || registrando}
          onClick={() => {
            const emCurso = aoConfirmar({
              recebidoPor,
              foto,
              marcarLocal: entregue && localAConfirmar && marcarLocal,
              juntas: vaoJuntas,
            });
            if (emCurso instanceof Promise) {
              setRegistrando(true);
              const terminou = () => setRegistrando(false);
              emCurso.then(terminou, terminou);
            }
          }}
        >
          {registrando
            ? 'Registrando… (lendo o GPS)'
            : vaoJuntas
              ? `✔ ${entregue ? 'Confirmar as' : 'Registrar nas'} ${outrasNotas.length + 1} notas`
              : `✔ ${entregue ? 'Confirmar entrega' : 'Registrar insucesso'}`}
        </button>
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
