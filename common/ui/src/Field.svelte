<script lang="ts">
  // A one-line field, its label inside. Only a required field has the indicator dot; `status` is what a screen
  // reader hears of it at rest, and the fields script keeps both current.
  let {
    label,
    name,
    type = 'text',
    required = true,
    status,
    autocomplete,
    pattern,
    title,
    value,
    inputmode,
    maxlength,
    min,
    max,
    error,
  }: {
    label: string;
    name: string;
    type?: 'text' | 'email' | 'tel' | 'url' | 'date' | 'datetime-local';
    required?: boolean;
    /** "Required, not filled in yet." in the page's language. */
    status: string;
    autocomplete?: AutoFill;
    pattern?: string;
    /** What the pattern asks for, e.g. `name@example.com`. */
    title?: string;
    /** What the field starts with. */
    value?: string;
    inputmode?: 'decimal' | 'numeric';
    maxlength?: number;
    /** The first and the last day a date can be, `YYYY-MM-DD`. */
    min?: string;
    max?: string;
    /** The id of the message that says what the server found wrong with the value. */
    error?: string;
  } = $props();

  const described = $derived([error, required && `st-${name}`].filter(Boolean).join(' ') || undefined);
</script>

<label class={['fld fbox', required && 'req', error && 'err']}><span class="lb">{label}</span><input {type} {name} {required} {autocomplete} aria-describedby={described} {pattern} {title} {value} {inputmode} {maxlength} {min} {max} aria-invalid={error ? 'true' : undefined}>{#if required}<span class="dot" aria-hidden="true"></span><span class="sr" id="st-{name}">{status}</span>{/if}</label>
