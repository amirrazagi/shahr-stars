/** Import `.sql` files as plain text (see the Text rule in wrangler.toml). */
declare module '*.sql' {
  const content: string;
  export default content;
}
