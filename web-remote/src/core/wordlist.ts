/** The words a generated passphrase is made of: 1376 plain, lowercase, easy to
 *  type English words (3 to 8 letters), no two alike. A word picked at random
 *  from this list carries about 10.4 bits; five of them about 52.
 *
 *  Kept in one string and split once, so the page ships it as one literal. The
 *  list is written for this page and is not a published standard list: its
 *  strength is the count of words and the random choice, nothing else. Never
 *  reorder or edit it casually; a generated passphrase does not depend on it
 *  afterwards (the person keeps the words, not an index). */
const RAW =
  'able acid acorn acre actor adapt adult after again agent agree ahead alarm album alert alien ' +
  'alive allow alloy alone alpha amber ample angel anger angle ankle apple apron arch arena argue ' +
  'armor army arrow ash aside atlas atom attic audio autumn avoid awake award axis baby back ' +
  'bacon badge bagel baker balance ball bamboo banana band bank barn basic basil basin batch ' +
  'beach beacon beam bean bear beard beast bee beef beer begin bell belt bench berry bike bill ' +
  'bird birth bishop black blade blank blast blaze blend bless blind block blond bloom blue blunt ' +
  'board boat body bold bolt bone bonus book boot border boss bottle bounce bowl brain brake ' +
  'branch brave bread break brick bride brief bright brisk broad bronze brook broom brown brush ' +
  'bubble bucket budget buffalo build bulb bunch bundle burn burst bus bush butter button buyer ' +
  'cabin cable cactus cage cake calm camel camp canal candle candy cane canoe canvas canyon cape ' +
  'card cargo carpet carrot carry cart case cash castle cat catch cattle cave cedar cell cello ' +
  'cement chain chair chalk champ chance change chaos charm chart chase cheap check cheek cheese ' +
  'chef cherry chess chest chick chief child chill chimney chip choir chord chrome cider cinema ' +
  'circle city civil claim clam clap class clay clean clear clerk click cliff climb clinic clip ' +
  'clock cloth cloud clown club clue coach coal coast coat cobra cocoa code coffee coil coin cold ' +
  'collar colony color comb comet comic coral cord corn cost cotton couch cougar count court ' +
  'cover cow crab craft crane crash crate crawl cream creek crew cricket crisp crop cross crowd ' +
  'crown crumb crush crust cube cup curb curl curry curve cycle daily dairy daisy dance dandy ' +
  'dark dart dash data date dawn deal debate decade deck deep deer delta denim dense depth desert ' +
  'desk detail dial diary diet dig dime dine dinner disco dish ditch dive dock doctor dog dollar ' +
  'dolphin dome donkey donor door dose dough dove down dozen draft dragon drain drama draw dream ' +
  'dress drift drill drink drive drop drum duck dune dust duty eagle early earth easel east easy ' +
  'echo edge eel egg eight elbow elder elect elf elk elm ember emerald empty enamel end enemy ' +
  'engine enjoy enter entry envoy epoch equal erase error essay even event exact exam exit extra ' +
  'eye fable face fact fade fair fairy faith fall false fame fan fancy farm fast fate fault feast ' +
  'feather fence fern ferry fetch fever fiber field fig file film final finch find fine finger ' +
  'fire firm fish fist five flag flame flash flat flavor fleet flint flip float flock flood floor ' +
  'flour flow flower fluid flute foam fog foil fold folk food foot force forest forge fork form ' +
  'fort forum fossil fox frame fresh friend frog front frost fruit fudge fuel fun fund fur fuse ' +
  'gadget gain galaxy gallop game gap garage garden garlic gas gate gear gem genius gentle ghost ' +
  'giant gift ginger giraffe girl glad glass glide globe glove glow glue goat gold golf good ' +
  'goose gorge grace grade grain grand grape graph grass gravel gravy great green grid grill grin ' +
  'grip groom group grove grow guard guess guest guide guitar gull gym habit hail hair half hall ' +
  'hammer hand happy harbor hard harp harvest hat hatch hawk hay hazel head heart heat heavy ' +
  'hedge heel hello helmet help hen herb herd hero hill hint hip hive hobby hockey hold hole ' +
  'holly home honey hood hook hope horn horse hotel hour house hover human humor hunt hurry hut ' +
  'ice icon idea igloo image inch index ink inn inside iris iron island item ivory ivy jacket ' +
  'jade jam jar jaw jazz jeans jelly jet jewel job join joke journal joy judge juice jump jungle ' +
  'junior jury kayak keen kettle key kick kid kind king kiosk kiss kit kitchen kite kitten kiwi ' +
  'knee knife knit knob knot koala label lace ladder lake lamb lamp land lane lantern lap laser ' +
  'latch laugh lava lawn layer leaf lean leap learn leash left lemon lend lens leopard lesson ' +
  'letter level lever lily limb lime line link lion lip list lively lizard llama load loaf lobby ' +
  'local lock lodge loft log lone long loop lotus loud lounge love low luck lumber lunar lunch ' +
  'lute lynx magic magnet maid mail main maize major maker mallet mango maple marble march mark ' +
  'market marsh mask mason match mate maze meadow meal meat medal melon memo menu mercy merge ' +
  'merit mesh metal meter mice middle might mild mile milk mill mind mine mint minute mirror mist ' +
  'mitten mix model moist molar mole money monk month moon moose moral moss moth motor mound ' +
  'mount mouse mouth movie much mud mug mule muscle museum music myth nail name nap navy neat ' +
  'neck need needle nerve nest net never news next nice night noble nod noise noodle noon north ' +
  'nose note novel nurse nut oak oar oasis oat ocean offer office often oil olive omega onion ' +
  'open opera orange orbit orchid order organ otter ounce outer oval oven owl owner oxygen oyster ' +
  'pace pack paddle page pail paint pair palace palm panda panel panic pants paper parade parcel ' +
  'park parrot party pass pasta paste patch path patrol pause pave paw pea peace peach peak pear ' +
  'pearl pecan pedal peel pen pencil penny pepper perch petal phone photo piano pick picnic piece ' +
  'pier pig pigeon pile pill pillow pilot pin pine pink pint pipe pitch pixel pizza place plain ' +
  'plan plane plant plate play plaza plow plum plus poem poet point polar pole polo pond pony ' +
  'pool poppy porch port post pot pouch pound powder power prairie press price pride prince print ' +
  'prize pulse pump punch pup pupil puppy pure purse puzzle quack quail quartz queen quest quick ' +
  'quiet quilt quiz quote rabbit raccoon race rack radar radio raft rail rain raise rake ranch ' +
  'range rapid raven razor reach read ready real reef relax relay remix rent reply rest rhyme rib ' +
  'ribbon rice rich ride ridge right ring rink river road roast robin robot rock rocket rod roll ' +
  'roof room root rope rose round route royal rubber ruby rug rule rumor run rush rust sack ' +
  'saddle safe sage sail salad salmon salt sand sauce saw scale scarf scene scoop scout screen ' +
  'screw sea seal seat seed seem sense serve seven shade shadow shake shape share shark sharp ' +
  'shed sheep sheet shelf shell shield shift shine ship shirt shoe shop shore short shovel show ' +
  'shrimp shy sick side sign silk silver simple sing sink siren six size skate sketch ski skill ' +
  'skin skirt sky slate sled sleep slice slide slim slope slow small smart smile smoke snack ' +
  'snail snake snap snow soap sock soda sofa soft soil solar solid solo song soon sound soup ' +
  'south space spare spark speak speed spell spice spider spike spin spirit splash sponge spoon ' +
  'sport spot spray spring spy square squid squirrel stable staff stage stair stamp stand star ' +
  'start state steam steel stem step stew stick still sting stir stone stool stop store storm ' +
  'story stove straw stream street stripe strong studio study stump style sugar suit sum summer ' +
  'sun sunny super supper swamp swan sweet swim swing switch sword syrup table tackle tag tail ' +
  'tailor talk tall tame tank tape target task taste taxi teach team tear teeth tennis tent term ' +
  'test text thank theme thick thin thing think thorn thread three thumb thunder ticket tide tidy ' +
  'tie tiger tile time tin tiny tip tire toast today toe token tomato tone tongue tool tooth top ' +
  'topic torch total touch tough tour towel tower town toy trace track trade trail train tray ' +
  'tree trend trial tribe trick trim trip troop truck true trunk trust tub tube tulip tuna tune ' +
  'tunnel turkey turn turtle twin twist type umbrella uncle under union unit upper urban urge use ' +
  'usual vacuum valley value van vase vault velvet verb verse vest video view villa vine violin ' +
  'visit vital vivid voice volume vote wagon waist walk wall walnut waltz wand warm wash wasp ' +
  'watch water wave wax way weasel web wedge week weigh whale wheat wheel whip whisk white whole ' +
  'wide wild willow wind wine wing winter wire wise wish wolf wonder wood wool word work world ' +
  'worm wrap wrist yacht yard yarn year yellow yoga yogurt young youth zebra zero zest zinc zone ' +
  'zoo'

export const WORDLIST: readonly string[] = RAW.split(' ')
