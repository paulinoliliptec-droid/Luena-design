import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // imapflow/mailparser/nodemailer usam módulos Node nativos: não os empacotar.
  serverExternalPackages: ["imapflow", "mailparser", "nodemailer"],
};

export default nextConfig;
