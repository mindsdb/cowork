/* The Ed25519 public key that page updates must be signed with, as the base64 of its SPKI DER
   encoding. The release signer reads the line below with a regex, so it stays on one line in
   exactly this shape. */
export const RELEASE_UI_PUBLIC_KEY = 'MCowBQYDK2VwAyEAVPxV/73cWNR9SowOn4wPqzwfkQy89sLVXEKa61sRYt0=';
