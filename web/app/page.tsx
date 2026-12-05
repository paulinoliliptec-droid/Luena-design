// Landing comercial Luena Design. Objectivo: levar o visitante a pedir orçamento pelo WhatsApp.
const WHATSAPP = "244944692292";
const wa = (text: string) => `https://wa.me/${WHATSAPP}?text=${encodeURIComponent(text)}`;
const WA_GERAL = wa("Olá Luena Design! Gostaria de pedir um orçamento.");

const destaques = [
  {
    nome: "Camisolas de Natal em sublimação total",
    preco: "15.000 Kz",
    escala: "13.000 Kz/un. acima de 10 unidades",
    tag: "Natal",
    cor: "orange",
  },
  {
    nome: "T-shirts de criança personalizadas",
    preco: "13.000 Kz",
    escala: "11.000 Kz/un. acima de 10 unidades",
    tag: "Família",
    cor: "cyan",
  },
  {
    nome: "Camisolas básicas Buk",
    preco: "3.500 Kz",
    escala: "Branca · outras cores 4.500 Kz",
    tag: "Básicos",
    cor: "navy",
  },
  {
    nome: "Mukua ou Workline",
    preco: "5.750 Kz",
    escala: "Ideal para equipas e uniformes",
    tag: "Empresas",
    cor: "yellow",
  },
];

const servicos = [
  { t: "Impressão e Estampagem", d: "Sublimação total, serigrafia e transfer em camisolas, t-shirts e peças técnicas.", icon: "print" },
  { t: "Brindes Personalizados", d: "Ofertas com a sua marca para eventos, empresas, escolas e igrejas.", icon: "gift" },
  { t: "Corte e Costura", d: "Uniformes e peças por medida, com acabamento e controlo de qualidade.", icon: "needle" },
  { t: "Design da Sua Arte", d: "Criamos ou adaptamos o seu logótipo e enviamos a proposta visual para aprovar.", icon: "pen" },
] as const;

const passos = [
  { n: "1", t: "Fale connosco", d: "Diga-nos o produto, a quantidade e a data pelo WhatsApp ou email." },
  { n: "2", t: "Receba a proposta", d: "Enviamos o orçamento e a proposta visual da sua peça." },
  { n: "3", t: "Aprove", d: "Pede ajustes até ficar como quer. Só produzimos depois da sua aprovação." },
  { n: "4", t: "Produção e entrega", d: "Produzimos com controlo de qualidade e combinamos o levantamento ou a entrega." },
];

const ocasioes = ["Natal", "Empresas", "Eventos", "Escolas", "Igrejas", "Desporto", "Casamentos", "Aniversários"];

function Icon({ name }: { name: "print" | "gift" | "needle" | "pen" | "chat" | "pin" | "mail" | "check" }) {
  const p = { width: 24, height: 24, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };
  switch (name) {
    case "print": return <svg {...p}><path d="M6 9V3h12v6" /><rect x="3" y="9" width="18" height="8" rx="2" /><path d="M7 14h10v7H7z" /></svg>;
    case "gift": return <svg {...p}><rect x="3" y="8" width="18" height="4" rx="1" /><path d="M5 12v9h14v-9M12 8v13M12 8S10.5 3 8 4.5 9.5 8 12 8zm0 0s1.5-5 4-3.5S14.5 8 12 8z" /></svg>;
    case "needle": return <svg {...p}><path d="M3 21 16 8" /><path d="M14 4a3 3 0 1 1 6 0 3 3 0 0 1-3 3" /><path d="M7 21c4-1 8-5 9-9" /></svg>;
    case "pen": return <svg {...p}><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" /></svg>;
    case "chat": return <svg {...p}><path d="M21 12a8.5 8.5 0 0 1-12.6 7.4L3 21l1.6-5.2A8.5 8.5 0 1 1 21 12z" /></svg>;
    case "pin": return <svg {...p}><path d="M12 21s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12z" /><circle cx="12" cy="9" r="2.5" /></svg>;
    case "mail": return <svg {...p}><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m3 7 9 6 9-6" /></svg>;
    case "check": return <svg {...p}><path d="m5 12 5 5L20 7" /></svg>;
  }
}

export default function Home() {
  return (
    <>
      <header className="nav">
        <div className="wrap nav-in">
          <a href="#topo" className="brand" aria-label="Luena Design — início">
            <img src="/logo-luena.svg" alt="" width={44} height={41} />
            <span>Luena <b>Design</b></span>
          </a>
          <nav className="links" aria-label="Secções">
            <a href="#destaques">Produtos</a>
            <a href="#servicos">Serviços</a>
            <a href="#como">Como funciona</a>
            <a href="#contacto">Contacto</a>
          </nav>
          <div className="nav-actions">
            <a className="btn btn-sm btn-ghost" href="/entrar">Entrar</a>
            <a className="btn btn-sm btn-wa" href={WA_GERAL} target="_blank" rel="noopener">
              <Icon name="chat" /> Orçamento
            </a>
          </div>
        </div>
      </header>

      <main id="topo">
        <section className="hero">
          <div className="wrap hero-grid">
            <div className="hero-copy">
              <p className="eyebrow">Têxtil · Impressão · Brindes · Costura</p>
              <h1>
                A sua marca, <span className="grad">estampada com qualidade</span>.
              </h1>
              <p className="lead">
                Camisolas em sublimação total, t-shirts, uniformes e brindes personalizados, produzidos em Luanda.
                Envie-nos a sua ideia e receba a proposta visual antes de produzirmos.
              </p>
              <div className="cta-row">
                <a className="btn btn-wa" href={WA_GERAL} target="_blank" rel="noopener">
                  <Icon name="chat" /> Pedir orçamento no WhatsApp
                </a>
                <a className="btn btn-ghost" href="#destaques">Ver produtos e preços</a>
              </div>
              <ul className="trust">
                <li><Icon name="check" /> Proposta visual antes de produzir</li>
                <li><Icon name="check" /> Preços especiais por quantidade</li>
                <li><Icon name="check" /> Atendimento rápido em português</li>
              </ul>
            </div>

            <div className="hero-art" aria-hidden="true">
              <div className="blob b1" />
              <div className="blob b2" />
              <div className="shirt">
                <svg viewBox="0 0 240 240">
                  <defs>
                    <linearGradient id="sh" x1="0" y1="0" x2="1" y2="1">
                      <stop offset="0" stopColor="#26a9e0" />
                      <stop offset="1" stopColor="#2e3191" />
                    </linearGradient>
                  </defs>
                  <path d="M80 30 L40 50 L20 95 L50 108 L58 90 L58 215 L182 215 L182 90 L190 108 L220 95 L200 50 L160 30 C150 48 130 56 120 56 C110 56 90 48 80 30 Z" fill="url(#sh)" />
                  <path d="M80 30 C90 48 110 56 120 56 C130 56 150 48 160 30" fill="none" stroke="#fdc90e" strokeWidth="5" />
                </svg>
                <img className="shirt-logo" src="/logo-luena.svg" alt="" />
              </div>
              <div className="chip chip-a">Sublimação total</div>
              <div className="chip chip-b">Entrega combinada</div>
            </div>
          </div>
        </section>

        <section className="band" aria-label="Ocasiões">
          <div className="marquee">
            {[...ocasioes, ...ocasioes].map((o, i) => (
              <span key={i}>{o}</span>
            ))}
          </div>
        </section>

        <section id="destaques" className="section">
          <div className="wrap">
            <div className="sec-head">
              <p className="eyebrow">Destaques</p>
              <h2>Produtos e preços de referência</h2>
              <p className="muted">Valores por unidade. O orçamento final depende da personalização e é confirmado pela nossa equipa.</p>
            </div>
            <div className="prod-grid">
              {destaques.map((p) => (
                <article className={`prod prod-${p.cor}`} key={p.nome}>
                  <span className="tag">{p.tag}</span>
                  <h3>{p.nome}</h3>
                  <p className="price">{p.preco}<small>/un.</small></p>
                  <p className="scale">{p.escala}</p>
                  <a className="link-wa" href={wa(`Olá Luena Design! Tenho interesse em: ${p.nome}.`)} target="_blank" rel="noopener">
                    Pedir este produto →
                  </a>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section id="servicos" className="section alt">
          <div className="wrap">
            <div className="sec-head">
              <p className="eyebrow">Serviços</p>
              <h2>Tudo o que a sua marca precisa, num só lugar</h2>
            </div>
            <div className="svc-grid">
              {servicos.map((s) => (
                <div className="svc" key={s.t}>
                  <div className="svc-ic"><Icon name={s.icon} /></div>
                  <h3>{s.t}</h3>
                  <p>{s.d}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section id="como" className="section">
          <div className="wrap">
            <div className="sec-head">
              <p className="eyebrow">Como funciona</p>
              <h2>Do pedido à entrega, sem complicações</h2>
            </div>
            <ol className="steps">
              {passos.map((s) => (
                <li key={s.n}>
                  <span className="num">{s.n}</span>
                  <h3>{s.t}</h3>
                  <p>{s.d}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section className="cta-band">
          <div className="wrap cta-in">
            <div>
              <h2>Tem um evento ou uma encomenda para breve?</h2>
              <p>Diga-nos a data e a quantidade. Respondemos com o orçamento e a proposta visual.</p>
            </div>
            <a className="btn btn-light" href={WA_GERAL} target="_blank" rel="noopener">
              <Icon name="chat" /> Falar no WhatsApp
            </a>
          </div>
        </section>

        <section id="contacto" className="section">
          <div className="wrap contact-grid">
            <div className="sec-head left">
              <p className="eyebrow">Contacto</p>
              <h2>Visite-nos ou fale connosco</h2>
              <p className="muted">A qualidade próxima de si.</p>
            </div>
            <div className="contact-cards">
              <a className="ccard" href="https://www.google.com/maps/search/?api=1&query=Bairro+M%C3%A1rtires+de+Kifangondo+Luanda" target="_blank" rel="noopener">
                <Icon name="pin" />
                <div><strong>Morada</strong><span>Luanda, Bairro Mártires de Kifangondo, Rua Nº 1</span></div>
              </a>
              <a className="ccard" href={WA_GERAL} target="_blank" rel="noopener">
                <Icon name="chat" />
                <div><strong>WhatsApp</strong><span>+244 944 692 292</span></div>
              </a>
              <a className="ccard" href="mailto:comercial@luenadesign.com">
                <Icon name="mail" />
                <div><strong>Email comercial</strong><span>comercial@luenadesign.com</span></div>
              </a>
              <a className="ccard" href="mailto:geral@luenadesign.com">
                <Icon name="mail" />
                <div><strong>Email geral</strong><span>geral@luenadesign.com</span></div>
              </a>
            </div>
          </div>
        </section>
      </main>

      <footer className="foot">
        <div className="wrap foot-in">
          <span className="brand small"><img src="/logo-luena.svg" alt="" width={32} height={30} /> Luena Design</span>
          <span>© {new Date().getFullYear()} Luena Design · Luanda, Angola</span>
        </div>
      </footer>

      <a className="wa-float" href={WA_GERAL} target="_blank" rel="noopener" aria-label="Pedir orçamento no WhatsApp">
        <Icon name="chat" />
      </a>
    </>
  );
}
