// The desktop's two questions: a yes for a dangerous action, and one answer the autopilot
// needs. The phone's are pages/Prompts.jsx.
import { useState } from "react";
import Icon from "./Icon";

// Mid-task clarify dialog: the autopilot hit genuine ambiguity and asked ONE
// question. Holds its own input state so typing doesn't re-render the whole app.
function ClarifyPrompt({ request, onRespond }) {
  const [answer, setAnswer] = useState(""); // fresh per question: the caller keys on its id
  if (!request) return null;
  const submit = () => onRespond(request.id, answer.trim(), request.taskId);
  return (
    <div className="perm-overlay">
      <div className="perm-dialog" role="alertdialog" aria-label="JARVIS needs your input">
        <div className="perm-icon">
          <Icon name="help" size={26} />
        </div>
        <div className="perm-kicker">JARVIS needs an answer</div>
        <div className="perm-desc">{request.question}</div>
        <input
          className="clarify-input"
          autoFocus
          value={answer}
          onChange={(e) => setAnswer(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && answer.trim()) submit();
          }}
          placeholder="Type your answer…"
        />
        <div className="perm-actions">
          <button className="perm-deny" onClick={() => onRespond(request.id, "", request.taskId)}>
            Skip
          </button>
          <button className="perm-approve" disabled={!answer.trim()} onClick={submit}>
            Send
          </button>
        </div>
      </div>
    </div>
  );
}

export default function DesktopPrompts({ permission, onPermission, clarify, onClarify }) {
  return (
    <>
      {permission && (
        <div className="perm-overlay">
          <div className="perm-dialog" role="alertdialog" aria-label="Permission required">
            <div className="perm-icon">
              <Icon name="alert" size={26} />
            </div>
            <div className="perm-kicker">Needs your approval</div>
            <div className="perm-desc">
              JARVIS wants to <strong>{permission.description}</strong>.
            </div>
            <div className="perm-sub">This action needs your explicit approval.</div>
            <div className="perm-actions">
              <button className="perm-deny" onClick={() => onPermission(permission.id, false)}>
                Deny
              </button>
              <button className="perm-approve" onClick={() => onPermission(permission.id, true)}>
                Approve
              </button>
            </div>
          </div>
        </div>
      )}
      <ClarifyPrompt key={clarify?.id} request={clarify} onRespond={onClarify} />
    </>
  );
}
