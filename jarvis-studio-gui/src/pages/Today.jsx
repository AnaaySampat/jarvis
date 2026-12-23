/* Today.jsx — the phone's page of the day: what is running, what waits, what is planned. */
import AgentActivity from "../components/AgentActivity";

export default function Today({ open, onClose, nav, tasks, timings, taskActions }) {
  if (!open) return null;
  return (
    <AgentActivity
      tasks={tasks}
      timings={timings}
      onClose={onClose}
      {...taskActions}
      onReview={() => {
        onClose();
        nav.conversation();
      }}
    />
  );
}
