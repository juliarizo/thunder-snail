# Thunder Snail

Joc web multijugador per a 2–4 persones. La interfície és en català i està feta amb HTML, CSS i JavaScript. Node.js sincronitza els moviments i les rondes entre els navegadors amb Server-Sent Events.

## Executar el joc

Amb Node.js 20 o posterior, executa `npm start` i obre [localhost:3000](http://localhost:3000). El joc funciona sense instal·lar dependències. Per provar el multijugador al mateix ordinador, obre dues pestanyes i entra a la mateixa sala amb noms diferents.

Per jugar des de dispositius diferents a la mateixa xarxa, tots han d’obrir l’adreça IP local de l’ordinador que executa el servidor, amb el port `3000`. Per jugar per Internet, cal allotjar el servidor Node.js i compartir-ne l’adreça. Es pot configurar el port amb la variable d’entorn `PORT`. Les sales són en memòria i es perden quan s’atura el servidor.

## Regles

1. Crea una partida i comparteix el codi. L’amfitrió pot començar quan hi hagi almenys dos jugadors connectats.
2. El cargol avança automàticament. Toca WASD, les fletxes o els controls tàctils per girar. Si arribes al límit del mapa, gira per continuar. Tens 20 segons per recollir flors abans que caigui la sal.
3. Si la teva defensa iguala o supera el dany de la sal, guanyes una moneda. Si et falta defensa, la sal et deixa sense vida i no guanyes cap moneda. Si tots sobreviuen i es juga una altra ronda, la defensa torna a zero.
4. El dany inicial és de 5 i augmenta un punt en tres de cada quatre canvis de ronda. Cada flor dona sempre un punt de defensa. El mapa comença amb 60 flors i en perd dues per ronda mentre n'hi hagi prou perquè tots els jugadors es puguin protegir.
5. El joc acaba quan un cargol es queda sense vida o quan algú arriba a 10 monedes. El podi s’ordena per monedes i els empats comparteixen posició. Des del podi podeu tornar a la mateixa sala.
