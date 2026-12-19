interface FixedFieldProps {
  label: string;
  value: string;
}

/**
 * A value the form cannot change, shown as text. A greyed-out input reads as
 * "you may not edit this yet" and invites a hunt for whatever unlocks it.
 */
export default function FixedField({ label, value }: FixedFieldProps) {
  return (
    <div className="tt-field" data-fixed-field>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}
