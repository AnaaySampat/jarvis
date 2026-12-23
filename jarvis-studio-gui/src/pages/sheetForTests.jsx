/* sheetForTests.jsx — stands in for components/Sheet in the pages' tests: no portal and no
   window, everything a sheet shows in the order it shows it, its buttons real buttons.
     vi.mock("../components/Sheet", () => import("./sheetForTests")) */

const Press = ({ label, onClick, disabled, form }) => (
  <button type={form ? "submit" : "button"} form={form} disabled={disabled} onClick={onClick}>
    {label}
  </button>
);

export default function Sheet({
  open,
  title,
  onClose,
  actions,
  action,
  second,
  low,
  footer,
  children,
}) {
  if (!open) return null;
  return (
    <section data-title={title} data-low={Boolean(low)}>
      <button type="button" aria-label="Close" onClick={onClose} />
      <h1>{title}</h1>
      {actions}
      {children}
      {action && <Press {...action} />}
      {second && <Press {...second} />}
      {footer}
    </section>
  );
}

export const HeaderButton = ({ label, onClick }) => (
  <button type="button" aria-label={label} onClick={onClick} />
);
