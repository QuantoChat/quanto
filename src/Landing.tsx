import { useEffect, useRef, useState } from "react";
import { animate, createScope } from "animejs";
import {
  ChevronLeft,
  Check,
  CheckCheck,
  Plus,
  Phone,
  Send,
  LockKeyhole,
  MessageCircle,
  Users,
  Radio,
  ChevronDown,
} from "lucide-react";
import Brand, { EclipseMark } from "./Brand";

type Props = {
  onStart: (mode: "create" | "login") => void;
  onSecurity: () => void;
};
const experiences = [
  {
    name: "Messages",
    icon: MessageCircle,
    title: "The everyday, kept personal.",
    text: "A thought, a photo, a plan for later. Direct messages and attachments are encrypted on your device before they reach the relay.",
    note: "Example conversation",
    kind: "chat",
  },
  {
    name: "Groups",
    icon: Users,
    title: "A space for your inner circle.",
    text: "Bring up to eight people into an invitation-only group. Messages are encrypted separately for each joined member.",
    note: "Group names and membership remain visible to the relay.",
    kind: "group",
  },
  {
    name: "Channels",
    icon: Radio,
    title: "Know what you’re sharing.",
    text: "Start a public channel to be heard, or a private channel with approved members. Public posts are public; private posts are encrypted.",
    note: "Private channel names and handles can still be discovered.",
    kind: "channel",
  },
  {
    name: "Calls",
    icon: Phone,
    title: "Some things are better said.",
    text: "Move from messages to a voice or video call with a verified contact. Both people need to keep Quanto open and unlocked.",
    note: "Calls use conventional WebRTC encryption, not post-quantum media encryption.",
    kind: "call",
  },
];
function PhonePreview({ verify = false }: { verify?: boolean }) {
  return (
    <div
      className={"al-phone " + (verify ? "al-verify-phone" : "al-chat-phone")}
      aria-label={
        verify
          ? "Illustrative contact-key verification screen"
          : "Illustrative encrypted conversation"
      }
    >
      <div className="al-phone-status">
        <span>9:41</span>
        <i />
        <span>▰</span>
      </div>
      <div className="al-phone-heading">
        <ChevronLeft size={17} />
        {verify ? (
          <strong>Verify contact</strong>
        ) : (
          <>
            <span className="al-person">M</span>
            <span>
              <strong>Maya</strong>
              <small>
                <LockKeyhole size={9} /> Encrypted messages
              </small>
            </span>
            <Phone size={15} />
          </>
        )}
      </div>
      {verify ? (
        <div className="al-verify-content">
          <div className="al-horizon-avatar" />
          <h3>Maya</h3>
          <p>Compare this key with Maya using another trusted channel.</p>
          <div className="al-key">
            A72F 8C91
            <br />
            3D06 B4E2
          </div>
          <small>Illustrative key</small>
          <span className="al-verify-button">
            <Check size={14} /> Compare codes
          </span>
        </div>
      ) : (
        <div className="al-phone-conversation">
          <span className="al-phone-day">Today</span>
          <p>
            Made it to the venue.
            <br />
            Still on for tomorrow?
            <small>
              9:22 <CheckCheck size={11} />
            </small>
          </p>
          <p className="al-received">
            Yes — looking forward
            <br />
            to it.
          </p>
          <div className="al-shared-photo">
            <span>A little closer.</span>
          </div>
          <p>
            I’ll send the details here
            <br />
            in a bit.
            <small>
              9:25 <CheckCheck size={11} />
            </small>
          </p>
          <span className="al-encrypted">
            <LockKeyhole size={10} /> Encrypted message
          </span>
          <div className="al-phone-compose">
            <Plus size={17} />
            <span>Message…</span>
            <Send size={14} />
          </div>
        </div>
      )}
      <div className="al-home-indicator" />
    </div>
  );
}
export default function Landing({ onStart, onSecurity }: Props) {
  const root = useRef<HTMLElement>(null);
  const [active, setActive] = useState(0);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const experience = experiences[active];
  useEffect(() => {
    const preference = matchMedia("(prefers-reduced-motion: reduce)");
    let scope: ReturnType<typeof createScope> | undefined;
    const run = () => {
      scope?.revert();
      scope = undefined;
      if (!preference.matches)
        scope = createScope({ root }).add(() => {
          animate(".al-hero-copy", {
            opacity: [0, 1],
            translateY: [16, 0],
            duration: 700,
            ease: "outQuad",
          });
          animate(".al-hero-devices", {
            opacity: [0, 1],
            translateY: [24, 0],
            duration: 900,
            delay: 120,
            ease: "outQuad",
          });
        });
    };
    run();
    preference.addEventListener("change", run);
    return () => {
      scope?.revert();
      preference.removeEventListener("change", run);
    };
  }, []);
  return (
    <main className="afterlight" ref={root}>
      <a className="al-skip" href="#al-main">
        Skip to content
      </a>
      <section className="al-hero">
        <img
          className="al-hero-art"
          src="/brand/afterlight-architecture.png"
          alt=""
          fetchPriority="high"
          width="1536"
          height="1024"
        />
        <header className="al-nav">
          <a className="al-home" href="#al-main" aria-label="Quanto home">
            <Brand />
          </a>
          <nav aria-label="Main navigation">
            <a href="#al-privacy">Privacy</a>
            <a href="#al-experience">The experience</a>
            <button className="al-nav-login" onClick={() => onStart("login")}>
              Log in
            </button>
            <button
              className="al-button al-nav-start"
              onClick={() => onStart("create")}
            >
              Try Quanto
            </button>
          </nav>
        </header>
        <div className="al-hero-layout" id="al-main">
          <div className="al-hero-copy">
            <p className="al-overline">
              Post-quantum messaging. Human connection.
            </p>
            <h1>
              Your conversations
              <br />
              deserve a future.
            </h1>
            <p className="al-hero-description">
              A more considered place to connect. <br />
              Built with post-quantum cryptography for the messages you share.
            </p>
            <div className="al-hero-actions">
              <button className="al-button" onClick={() => onStart("create")}>
                Try Quanto
              </button>
              <a href="#al-privacy">Explore the privacy</a>
            </div>
            <p className="al-release">
              Experimental release. Not independently audited.
            </p>
          </div>
          <div className="al-hero-devices">
            <PhonePreview />
            <PhonePreview verify />
            <span className="al-preview-label">
              A look at the direction. Illustrative interface.
            </span>
          </div>
        </div>
        <div className="al-hero-bottom">
          <span>A private conversation starts with two people.</span>
          <a href="#al-privacy" aria-label="Read about Quanto privacy">
            <ChevronDown size={20} />
          </a>
        </div>
      </section>
      <section className="al-privacy al-section" id="al-privacy">
        <div className="al-section-intro">
          <p className="al-kicker">Private, with perspective.</p>
          <h2>
            The conversation is yours.
            <br />
            The details matter.
          </h2>
          <p>
            Encryption should be more than a promise on a homepage. Here’s what
            Quanto does—and where its protection ends.
          </p>
        </div>
        <div className="al-privacy-rows">
          <article>
            <span className="al-row-label">On your device</span>
            <div>
              <h3>Encrypted before it leaves you.</h3>
              <p>
                Your direct messages, group messages and private channel posts
                are encrypted in your browser. The relay receives ciphertext,
                not the private message you wrote.
              </p>
            </div>
          </article>
          <article>
            <span className="al-row-label">Looking ahead</span>
            <div>
              <h3>Post-quantum at the message layer.</h3>
              <p>
                Quanto combines ML-KEM-768 key encapsulation, ML-DSA-65
                signatures and AES-256-GCM encryption. Using these primitives is
                a starting point; it does not make the whole app independently
                audited.
              </p>
            </div>
          </article>
          <article>
            <span className="al-row-label">Between people</span>
            <div>
              <h3>A familiar name isn’t enough.</h3>
              <p>
                Compare your contact’s full key fingerprint through another
                trusted channel. Verification helps you check the key behind the
                person you’re talking to.
              </p>
            </div>
          </article>
        </div>
        <div className="al-boundary">
          <LockKeyhole size={20} />
          <p>
            <strong>Private content doesn’t mean invisible activity.</strong>{" "}
            The relay can observe connection details, senders, recipients and
            timing. Quanto currently has no forward secrecy, and the browser
            host remains trusted.
          </p>
          <button onClick={onSecurity}>Read the security model</button>
        </div>
      </section>
      <section className="al-experience al-section" id="al-experience">
        <div className="al-experience-head">
          <div>
            <p className="al-kicker">Made for being in touch.</p>
            <h2>
              Familiar on the surface.
              <br />
              Thoughtful underneath.
            </h2>
          </div>
          <p>
            A place for the little things,
            <br />
            and the people behind them.
          </p>
        </div>
        <div className="al-product">
          <div className="al-product-copy">
            <div
              className="al-tabs"
              role="tablist"
              aria-label="Explore Quanto features"
            >
              {experiences.map((item, index) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.name}
                    ref={(el) => {
                      tabs.current[index] = el;
                    }}
                    id={"al-tab-" + index}
                    role="tab"
                    aria-selected={active === index}
                    aria-controls="al-feature-panel"
                    tabIndex={active === index ? 0 : -1}
                    onClick={() => setActive(index)}
                    onKeyDown={(e) => {
                      let next = index;
                      if (e.key === "ArrowRight") next = (index + 1) % 4;
                      else if (e.key === "ArrowLeft") next = (index + 3) % 4;
                      else if (e.key === "Home") next = 0;
                      else if (e.key === "End") next = 3;
                      else return;
                      e.preventDefault();
                      setActive(next);
                      tabs.current[next]?.focus();
                    }}
                  >
                    <Icon size={18} />
                    {item.name}
                  </button>
                );
              })}
            </div>
            <div
              role="tabpanel"
              id="al-feature-panel"
              aria-labelledby={"al-tab-" + active}
              tabIndex={0}
            >
              <h3>{experience.title}</h3>
              <p>{experience.text}</p>
              <p className="al-product-note">{experience.note}</p>
            </div>
            <button className="al-text-link" onClick={() => onStart("create")}>
              Make your first connection
            </button>
          </div>
          <div className={"al-product-scene al-scene-" + experience.kind}>
            {active === 0 ? (
              <PhonePreview />
            ) : active === 1 ? (
              <div className="al-feature-demo">
                <div className="al-demo-avatars">
                  <span>M</span>
                  <span>A</span>
                  <span>J</span>
                </div>
                <h4>The weekend crew</h4>
                <p>Invitation-only group</p>
                <div className="al-demo-message">
                  Maya <span>Same place on Saturday?</span>
                </div>
                <div className="al-demo-message al-demo-sent">
                  You <span>Wouldn’t miss it.</span>
                </div>
                <small>
                  <LockKeyhole size={12} /> Encrypted for each joined member
                </small>
              </div>
            ) : active === 2 ? (
              <div className="al-feature-demo">
                <Radio size={32} />
                <h4>A little inspiration</h4>
                <p>@afterhours</p>
                <div className="al-channel-photo" />
                <strong>Something worth sharing.</strong>
                <small>Public channel · Illustrative preview</small>
              </div>
            ) : (
              <div className="al-feature-demo al-call-demo">
                <span className="al-call-avatar">M</span>
                <h4>Maya</h4>
                <p>Voice & video, when you’re both here.</p>
                <div className="al-call-icons">
                  <Phone size={22} />
                  <Users size={22} />
                  <MessageCircle size={22} />
                </div>
                <small>Illustrative call preview</small>
              </div>
            )}
          </div>
        </div>
      </section>
      <section className="al-faq al-section">
        <div>
          <p className="al-kicker">A few things to know.</p>
          <h2>
            Clarity is part
            <br />
            of privacy.
          </h2>
        </div>
        <div className="al-questions">
          <details>
            <summary>
              What does “post-quantum” mean here?
              <Plus size={18} />
            </summary>
            <p>
              Quanto uses cryptographic algorithms designed to resist attacks
              from future quantum computers: ML-KEM-768 for message key
              encapsulation and ML-DSA-65 for signatures. That describes the
              message cryptography—not a guarantee that the entire product is
              quantum-proof.
            </p>
          </details>
          <details>
            <summary>
              Are calls and public channels protected the same way?
              <Plus size={18} />
            </summary>
            <p>
              No. Voice and video use conventional WebRTC encryption, not
              post-quantum media encryption. Public channel posts are readable
              by others. Private channel posts are encrypted for approved
              members.
            </p>
          </details>
          <details>
            <summary>
              Do I need a wallet or a phone number?
              <Plus size={18} />
            </summary>
            <p>
              Neither is needed to create a Quanto identity. You choose a
              display name, username and a password. An Ethereum wallet link is
              optional; it doesn’t control your messaging keys or recover your
              account.
            </p>
          </details>
          <details>
            <summary>
              How do I log in on another device?
              <Plus size={18} />
            </summary>
            <p>
              Log in with your username and password. Your encrypted keys and
              contacts are restored on your device. Older accounts need a
              one-time username setup on their original device or from an
              encrypted backup. There is no password reset yet.
            </p>
          </details>
          <details>
            <summary>
              Is Quanto ready for sensitive conversations?
              <Plus size={18} />
            </summary>
            <p>
              Not yet. This is experimental software without an independent
              security audit, forward secrecy or post-compromise recovery. Use
              test conversations while these limitations remain.
            </p>
            <button className="al-text-link" onClick={onSecurity}>
              Read all security details
            </button>
          </details>
        </div>
      </section>
      <section className="al-closing">
        <EclipseMark />
        <h2>
          A little closer.
          <br />A little more considered.
        </h2>
        <p>Explore a different future for your conversations.</p>
        <button className="al-button" onClick={() => onStart("create")}>
          Try Quanto
        </button>
        <span>Experimental. Start with a test conversation.</span>
      </section>
      <footer className="al-footer">
        <Brand />
        <span>
          Post-quantum messaging.
          <br />
          Human connection.
        </span>
        <div>
          <button onClick={onSecurity}>Security model</button>
          <button onClick={() => onStart("login")}>Log in</button>
        </div>
      </footer>
    </main>
  );
}
