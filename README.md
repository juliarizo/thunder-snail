# Thunder Snail

Joc web multijugador per a 2–4 persones. La interfície és en català i està feta amb HTML, CSS i JavaScript. Node.js sincronitza els moviments i les rondes entre els navegadors amb Server-Sent Events.

**[Juga a Thunder Snail a Render](https://thunder-snail.onrender.com/)**

## Executar el joc en local

Amb Node.js 20 o posterior, executa `npm start` i obre [localhost:3000](http://localhost:3000). El joc funciona sense instal·lar dependències. Per provar el multijugador al mateix ordinador, obre dues pestanyes i entra a la mateixa sala amb noms diferents.

Per jugar des de dispositius diferents a la mateixa xarxa, tots han d’obrir l’adreça IP local de l’ordinador que executa el servidor, amb el port `3000`. Per jugar per Internet, cal allotjar el servidor Node.js i compartir-ne l’adreça. Es pot configurar el port amb la variable d’entorn `PORT`. Les sales són en memòria i es perden quan s’atura el servidor.

## Regles

1. Crea una partida i comparteix el codi. L’amfitrió pot començar quan hi hagi almenys dos jugadors connectats.
2. El cargol avança automàticament. Toca WASD, les fletxes o els controls tàctils per girar. Si arribes al límit del mapa, gira per continuar. Tens 20 segons per recollir flors abans que caigui la sal.
3. Si la teva defensa iguala o supera la defensa necessària, guanyes una moneda. Si et falta defensa, la sal t’elimina. Si tots superen la ronda, la defensa torna a zero.
4. Calen 6 punts de defensa a la primera ronda i un punt més a cada ronda. Cada flor dona un punt. El mapa comença amb 60 flors i en perd dues per ronda mentre n'hi hagi prou perquè tots els jugadors es puguin protegir.
5. Prem F per disparar. Cada tret costa un punt de defensa i un impacte en treu tres al rival, fins a un mínim de zero.
6. El joc acaba quan la sal elimina un cargol o quan algú arriba a 10 monedes. El podi s’ordena per monedes i els empats comparteixen posició. Des del podi podeu tornar a la mateixa sala.
