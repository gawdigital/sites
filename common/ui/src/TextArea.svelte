<script lang="ts">
  // The message: a field that grows with the card instead of being resized.
  let {
    label,
    name,
    rows = 6,
    maxlength,
    required = true,
    status,
    value,
    error,
  }: {
    label: string;
    name: string;
    rows?: number;
    maxlength?: number;
    required?: boolean;
    /** "Required, not filled in yet." in the page's language. */
    status: string;
    /** What the field starts with. */
    value?: string;
    /** The id of the message that says what the server found wrong with the value. */
    error?: string;
  } = $props();

  const described = $derived([error, required && `st-${name}`].filter(Boolean).join(' ') || undefined);
</script>

<label class={['fld fbox', required && 'req', 'msg', error && 'err']}><span class="lb">{label}</span><textarea {name} {rows} {required} {maxlength} {value} aria-describedby={described} aria-invalid={error ? 'true' : undefined}></textarea>{#if required}<span class="dot" aria-hidden="true"></span><span class="sr" id="st-{name}">{status}</span>{/if}</label>
