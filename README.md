# LocalShare

Compartilhamento rápido de arquivos, links e textos entre computadores e celulares conectados à mesma rede Wi-Fi — **sem depender de nuvem externa** e sem exigir instalação de aplicativo no celular.

[![Baixar Instalador Windows](https://img.shields.io/github/v/release/Default138/localshare?include_prereleases&label=Download%20Windows%20(.exe)&style=for-the-badge&color=1b78ff)](https://github.com/Default138/localshare/releases)

---

## Principais Funcionalidades

- **Conexão instantânea por QR Code:** Abra o LocalShare no PC e escaneie o QR Code com a câmera do celular.
- **Múltiplos arquivos via streaming local:** Transfira fotos, vídeos, PDFs e arquivos grandes direto pela rede local com barra de progresso e velocidade em tempo real.
- **Compartilhamento rápido de textos e links:** Envie anotações ou URLs e copie com um toque no outro aparelho.
- **Descoberta automática entre PCs:** Computadores com o LocalShare aberto na mesma rede Wi-Fi aparecem automaticamente na aba *Receber*.
- **Proteção opcional por senha/PIN:** Restrinja o acesso quando estiver em redes Wi-Fi compartilhadas.
- **Temas Escuro e Claro:** Alterne entre o modo escuro (índigo/azul) e o modo claro minimalista.
- **Verificador de atualizações:** Aviso integrado quando uma nova Release é publicada no GitHub.

---

## Como Usar (Instalador Windows)

1. Baixe o instalador `LocalShare-Setup-*.exe` na aba [**Releases**](https://github.com/Default138/localshare/releases).
2. Instale e abra o **LocalShare** no computador.
   - Na primeira abertura, permita o acesso em **Redes privadas** no Firewall do Windows.
3. Com o celular conectado ao **mesmo Wi-Fi**, escaneie o QR Code exibido na tela.
4. Use a aba **Enviar** para mandar arquivos ou textos e a aba **Histórico** para baixar itens recebidos. Os arquivos enviados ao PC ficam salvos em `Downloads/LocalShare`.

---

## Executar em Modo de Desenvolvimento

```bash
git clone [https://github.com/Default138/localshare.git](https://github.com/Default138/localshare.git)
cd localshare
npm install
npm run icon
npm start